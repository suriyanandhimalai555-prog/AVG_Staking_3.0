import cron from "node-cron";
import { pool } from "../config/db.js";

// First number in a value like "1%", "Daily 1.5%" or "3X"
const parseNumber = (value, fallback = 0) => {
  const match = String(value ?? "").match(/\d+(\.\d+)?/);
  return match ? parseFloat(match[0]) : fallback;
};

cron.schedule(
  "50 23 * * 1-5",
  async () => {
    console.log("Running ROI cron at 11:50 PM IST...");

    try {
      const plans = await pool.query(`
        SELECT up.id, up.user_id, up.plan_id, up.amount, p.roi, p.ceiling_limit
        FROM user_plans up
        JOIN plans p ON p.id = up.plan_id
        WHERE up.status = 'active'
        ORDER BY up.id
      `);

      let paid = 0;
      let failed = 0;

      for (const plan of plans.rows) {
        // one bad plan must not stop the remaining plans
        try {
          const amount = Number(plan.amount || 0);
          const dailyROI = (amount * parseNumber(plan.roi)) / 100;

          if (dailyROI <= 0) {
            console.warn(`Skip plan ${plan.id}: amount=${plan.amount}, roi=${plan.roi}`);
            continue;
          }

          // same ceiling rule as userPlanController (not a fixed 2X)
          const maxReturn = amount * (parseNumber(plan.ceiling_limit, 2) || 2);

          // count only income that belongs to this plan's owner
          const totalRes = await pool.query(
            `
            SELECT
              COALESCE((SELECT SUM(amount) FROM roi_transactions
                        WHERE user_plan_id = $1), 0) AS roi,
              COALESCE((SELECT SUM(amount) FROM level_income
                        WHERE credited_user_plan_id = $1
                          AND user_id = $2
                          AND income_type IN ('direct','plan_direct','level')), 0) AS referral,
              EXISTS (SELECT 1 FROM roi_transactions
                      WHERE user_plan_id = $1
                        AND created_at > NOW() - INTERVAL '12 hours') AS paid_today
            `,
            [plan.id, plan.user_id]
          );

          const row = totalRes.rows[0];
          const currentTotal = Number(row.roi) + Number(row.referral);
          const remaining = Number((maxReturn - currentTotal).toFixed(2));

          if (remaining <= 0) {
            console.log(`Plan ${plan.id} reached ceiling: ${currentTotal}/${maxReturn}`);
            await pool.query(
              `UPDATE user_plans SET status='completed' WHERE id=$1`,
              [plan.id]
            );
            continue;
          }

          if (row.paid_today) continue;

          const todayROI = Math.min(dailyROI, remaining);

          await pool.query(
            `
            INSERT INTO roi_transactions
            (user_id, plan_id, user_plan_id, amount, total_earned, created_at)
            VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
            `,
            [plan.user_id, plan.plan_id, plan.id, todayROI, currentTotal + todayROI]
          );
          paid++;

          if (todayROI >= remaining) {
            await pool.query(
              `UPDATE user_plans SET status='completed' WHERE id=$1`,
              [plan.id]
            );
          }
        } catch (planErr) {
          failed++;
          console.error(`ROI failed for plan ${plan.id}, user ${plan.user_id}:`, planErr.message);
        }
      }

      console.log(`ROI cron completed: ${paid} paid, ${failed} failed, ${plans.rows.length} active`);
    } catch (err) {
      console.error("ROI CRON ERROR:", err);
    }
  },
  { timezone: "Asia/Kolkata" }
);