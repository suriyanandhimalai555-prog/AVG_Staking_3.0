import cron from "node-cron";
import { pool } from "../config/db.js";

// First number in a value like "0.5 % / Day" or "3 X"
const parseNumber = (value, fallback = 0) => {
  const match = String(value ?? "").match(/\d+(\.\d+)?/);
  return match ? parseFloat(match[0]) : fallback;
};
const round2 = (n) => Number(Number(n).toFixed(2));

// Status change marked as deliberate, so the DB status guard allows it
const setStatus = async (planId, from, to) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.manual_status', 'on', true)");
    const r = await client.query(
      `UPDATE user_plans SET status = $1 WHERE id = $2 AND status = $3`,
      [to, planId, from]
    );
    await client.query("COMMIT");
    return r.rowCount === 1;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(`Could not change plan ${planId} ${from} -> ${to}:`, e.message);
    return false;
  } finally {
    client.release();
  }
};

cron.schedule(
  "50 23 * * 1-5",
  async () => {
    console.log("Running ROI cron at 11:50 PM IST...");

    try {
      // Same data the Portfolio page (getUserPlans) uses:
      // every non-pending plan of users who have an active or completed plan
      const plansRes = await pool.query(`
        SELECT up.id, up.user_id, up.plan_id, up.amount, up.status, p.roi, p.ceiling_limit,
          COALESCE((SELECT SUM(r.amount) FROM roi_transactions r
                    WHERE r.user_plan_id = up.id AND r.user_id = up.user_id), 0) AS roi_paid,
          EXISTS (SELECT 1 FROM roi_transactions r
                  WHERE r.user_plan_id = up.id
                    AND r.created_at > NOW() - INTERVAL '12 hours') AS paid_recently
        FROM user_plans up
        JOIN plans p ON p.id = up.plan_id
        WHERE up.status <> 'pending'
          AND up.user_id IN (SELECT user_id FROM user_plans WHERE status IN ('active','completed'))
        ORDER BY up.user_id, up.created_at ASC, up.id ASC
      `);

      const refRes = await pool.query(`
        SELECT user_id, SUM(amount) AS total
        FROM level_income
        WHERE user_id IN (SELECT user_id FROM user_plans WHERE status IN ('active','completed'))
        GROUP BY user_id
      `);
      const referralByUser = new Map(refRes.rows.map((r) => [r.user_id, Number(r.total || 0)]));

      const byUser = new Map();
      for (const row of plansRes.rows) {
        if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
        byUser.get(row.user_id).push(row);
      }

      let paid = 0, reactivated = 0, nowFull = 0, failed = 0;

      for (const [userId, userPlans] of byUser) {
        // 1) ROI is locked first on each plan
        const state = userPlans.map((p) => ({
          ...p,
          max: Number(p.amount || 0) * (parseNumber(p.ceiling_limit, 2) || 2),
          used: Number(p.roi_paid || 0),
        }));

        // 2) all referral income fills the oldest plan first (same as Portfolio page)
        let referral = referralByUser.get(userId) || 0;
        for (const s of state) {
          if (referral <= 0) break;
          const take = Math.min(Math.max(0, s.max - s.used), referral);
          s.used += take;
          referral -= take;
        }

        // 3) decide from real room left, not from the saved status
        for (const s of state) {
          if (s.status !== "active" && s.status !== "completed") continue; // inactive stays untouched

          try {
            const remaining = round2(s.max - s.used);

            if (remaining <= 0) {
              if (s.status === "active") {
                nowFull++;
                console.log(`Plan ${s.id} (user ${userId}) full: ${round2(s.used)}/${round2(s.max)} -> completed, no ROI`);
                await setStatus(s.id, "active", "completed");
              }
              continue;
            }

            // plan has room but was wrongly marked completed -> bring it back
            if (s.status === "completed") {
              const ok = await setStatus(s.id, "completed", "active");
              if (!ok) continue;
              reactivated++;
              console.log(`Plan ${s.id} (user ${userId}) reactivated: ${round2(s.used)}/${round2(s.max)}`);
            }

            const dailyROI = round2((Number(s.amount || 0) * parseNumber(s.roi)) / 100);
            if (dailyROI <= 0) {
              console.warn(`Skip plan ${s.id}: amount=${s.amount}, roi=${s.roi}`);
              continue;
            }
            if (s.paid_recently) continue;

            const todayROI = Math.min(dailyROI, remaining);

            await pool.query(
              `INSERT INTO roi_transactions
               (user_id, plan_id, user_plan_id, amount, total_earned, created_at)
               VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)`,
              [s.user_id, s.plan_id, s.id, todayROI, round2(s.used + todayROI)]
            );
            paid++;

            if (todayROI >= remaining) await setStatus(s.id, "active", "completed");
          } catch (planErr) {
            failed++;
            console.error(`ROI failed for plan ${s.id}, user ${userId}:`, planErr.message);
          }
        }
      }

      console.log(
        `ROI cron completed: ${paid} paid, ${reactivated} reactivated, ${nowFull} newly full, ${failed} failed`
      );
    } catch (err) {
      console.error("ROI CRON ERROR:", err);
    }
  },
  { timezone: "Asia/Kolkata" }
);
