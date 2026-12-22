// Usage:
//   node import-roi.js ./roi-dec21.xlsx            -> check only, writes nothing to DB
//   node import-roi.js ./roi-dec21.xlsx --commit   -> insert
//
// Excel columns (row 1 = header):
//   A user_code | B plan_id | C amount | D created_at | E user_plan_id
// Identical rows are allowed (each one is inserted).
// E blank = oldest user_plan with room is picked automatically.

import pg from "pg";
import xlsx from "xlsx";
import dotenv from "dotenv";

dotenv.config();

// plan_id -> cap multiplier, and whether only 'active' user_plans may earn
const PLAN_RULES = {
  1: { multiplier: 2, activeOnly: false },
  2: { multiplier: 3, activeOnly: true },
};

// Returns "YYYY-MM-DD HH:mm:ss" exactly as written in Excel (no timezone shift), or null
function toUtcString(val) {
  let ms;

  if (typeof val === "number" && Number.isFinite(val)) {
    // Excel serial number
    ms = Date.UTC(1899, 11, 30) + Math.round(val * 86400) * 1000;
  } else {
    // Text cell: DD/MM/YYYY, hh:mm[:ss] [am|pm]
    const m = String(val).trim().match(
      /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?$/i
    );
    if (!m) return null;

    const [, d, mo, y, h, mi, s = "0", ap] = m;
    let hour = Number(h);
    if (ap) {
      if (hour < 1 || hour > 12) return null;
      hour = (hour % 12) + (ap.toLowerCase() === "pm" ? 12 : 0);
    }
    if (hour > 23 || Number(mi) > 59 || Number(s) > 59) return null;

    ms = Date.UTC(+y, mo - 1, +d, hour, +mi, +s);
    const check = new Date(ms);
    if (check.getUTCDate() !== +d || check.getUTCMonth() !== mo - 1) return null;
  }

  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function readRows(file) {
  const workbook = xlsx.readFile(file); // dates stay as serial numbers
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const data = xlsx.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "" });

  const rows = [];
  data.slice(1).forEach((r, i) => {
    if (r.every((c) => String(c).trim() === "")) return; // empty line

    const amountText = String(r[2]).replace(/[$₹,\s]/g, "");
    const upText = String(r[4] ?? "").trim();

    rows.push({
      line: i + 2, // Excel row number
      userCode: String(r[0]).trim(),
      planId: Number(r[1]),
      amount: amountText === "" ? NaN : Number(amountText),
      createdAt: toUtcString(r[3]),
      givenId: upText === "" ? null : Number(upText),
    });
  });
  return rows;
}

async function main() {
  const args = process.argv.slice(2);
  const commit = args.includes("--commit");
  const file = args.find((a) => !a.startsWith("--")) || "./roi-dec22.xlsx";

  const rows = readRows(file);
  if (!rows.length) throw new Error("No data rows in the Excel file");

  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSL === "off" ? false : { rejectUnauthorized: false },
  });
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    // nobody else can write ROI until we finish, so caps stay correct
    await client.query("LOCK TABLE roi_transactions IN SHARE ROW EXCLUSIVE MODE");

    const users = await client.query(
      "SELECT id, user_code FROM users WHERE user_code = ANY($1)",
      [[...new Set(rows.map((r) => r.userCode))]]
    );
    const userIds = new Map(users.rows.map((u) => [String(u.user_code), Number(u.id)]));
    const ids = [...userIds.values()];

    const planRes = await client.query(
      `SELECT id, user_id, plan_id, amount, status
         FROM user_plans
        WHERE user_id = ANY($1)
        ORDER BY created_at, id`,
      [ids]
    );
    const plans = planRes.rows.map((p) => ({
      id: Number(p.id),
      userId: Number(p.user_id),
      planId: Number(p.plan_id),
      amount: Number(p.amount),
      status: String(p.status ?? "").toLowerCase(),
      earned: 0,
    }));
    const planById = new Map(plans.map((p) => [p.id, p]));

    const usage = await client.query(
      `SELECT user_plan_id, SUM(amount) AS earned
         FROM roi_transactions
        WHERE user_id = ANY($1)
        GROUP BY user_plan_id`,
      [ids]
    );
    for (const u of usage.rows) {
      const p = planById.get(Number(u.user_plan_id));
      if (p) p.earned = Number(u.earned);
    }

    const existing = await client.query(
      `SELECT user_id, plan_id, user_plan_id,
              to_char(created_at, 'YYYY-MM-DD HH24:MI:SS') AS at
         FROM roi_transactions
        WHERE user_id = ANY($1) AND type = 'roi'`,
      [ids]
    );
    const paidPlan = new Set(existing.rows.map((e) => `${e.user_plan_id}|${e.at}`));
    const paidUser = new Set(existing.rows.map((e) => `${e.user_id}|${e.plan_id}|${e.at}`));

    const good = [];
    const errors = [];
      const fits = (p, amount) =>
      p.earned + amount <= p.amount * PLAN_RULES[p.planId].multiplier + 1e-6;
    const allowed = (p) => !PLAN_RULES[p.planId].activeOnly || p.status === "active";

    // rows with a user_plan_id first, so auto-pick can't take their room
    const ordered = [
      ...rows.filter((r) => r.givenId !== null),
      ...rows.filter((r) => r.givenId === null),
    ];

    for (const r of ordered) {
      const fail = (why) => errors.push({ line: r.line, userCode: r.userCode, why });
      const userId = userIds.get(r.userCode);

      if (!r.userCode || !PLAN_RULES[r.planId] || !(r.amount > 0) || !r.createdAt) {
        fail("invalid user_code / plan_id / amount / date");
        continue;
      }
      if (!userId) {
        fail("user not found");
        continue;
      }

      let plan;
      if (r.givenId !== null) {
        plan = planById.get(r.givenId);
        const key = `${r.givenId}|${r.createdAt}`;

        if (!plan || plan.userId !== userId || plan.planId !== r.planId) {
          fail(`user_plan_id ${r.givenId} does not belong to this user + plan`);
          continue;
        }
        if (!allowed(plan)) { fail(`user_plan_id ${plan.id} is not active`); continue; }
        if (paidPlan.has(key)) { fail("already in DB"); continue; }
        if (!fits(plan, r.amount)) { fail(`cap exceeded on user_plan_id ${plan.id}`); continue; }
      } else {
        if (paidUser.has(`${userId}|${r.planId}|${r.createdAt}`)) {
          fail("already in DB");
          continue;
        }
        plan = plans.find(
          (p) => p.userId === userId && p.planId === r.planId && allowed(p) && fits(p, r.amount)
        );
        if (!plan) { fail("no user_plan with room"); continue; }
      }

      plan.earned += r.amount;
      good.push({ ...r, userId, userPlanId: plan.id });
    }

    good.sort((a, b) => a.line - b.line);
    errors.sort((a, b) => a.line - b.line);

    // preview file: check the user_plan_id column before committing
    const report = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(
      report,
      xlsx.utils.json_to_sheet(
        good.map((g) => ({
          row: g.line, user_code: g.userCode, plan_id: g.planId, amount: g.amount,
          created_at: g.createdAt, user_plan_id: g.userPlanId,
        }))
      ),
      "ready"
    );
    xlsx.utils.book_append_sheet(report, xlsx.utils.json_to_sheet(errors), "errors");
    xlsx.writeFile(report, "./roi-preview.xlsx");

    console.log(`Rows: ${rows.length} | OK: ${good.length} | Problems: ${errors.length}`);
    console.log(`Total amount OK: ${good.reduce((s, g) => s + g.amount, 0)}`);
    errors.forEach((e) => console.log(`Row ${e.line} (${e.userCode}): ${e.why}`));

    // all or nothing
    if (errors.length || !commit) {
      await client.query("ROLLBACK");
      console.log(
        errors.length
          ? "NOTHING inserted. Fix the rows above and run again."
          : "Check only. Nothing inserted. Run again with --commit."
      );
      if (errors.length) process.exitCode = 1;
      return;
    }

    await client.query(
      `INSERT INTO roi_transactions
         (user_id, plan_id, amount, type, created_at, total_earned, user_plan_id)
       SELECT u, p, a, 'roi', c, a, up
         FROM unnest($1::int[], $2::int[], $3::numeric[], $4::timestamp[], $5::int[])
              AS t(u, p, a, c, up)`,
      [
        good.map((g) => g.userId),
        good.map((g) => g.planId),
        good.map((g) => g.amount),
        good.map((g) => g.createdAt),
        good.map((g) => g.userPlanId),
      ]
    );

    await client.query("COMMIT");
    console.log(`Inserted: ${good.length}`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Import failed:", err.message);
  process.exitCode = 1;
});
