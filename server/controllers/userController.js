// controllers/userController.js
import { pool } from "../config/db.js";
import bcrypt from "bcrypt";

/* ================= LEVEL INCOME LOGIC & PROCESSOR ================= */

/**
 * Distributes Level Income up to 7 levels deep based on downline eligibility targets.
 * Hardcoded configuration matching your exact business rules:
 * - Level 1: 5% (No volume target needed)
 * - Level 2: 4% (Requires $20,000 in Level 1 volume)
 * - Level 3: 3% (Requires $40,000 in Level 2 volume)
 * - Level 4: 2.5% (Requires $80,000 in Level 3 volume)
 * - Level 5: 2% (Requires $100,000 in Level 4 volume)
 * - Level 6: 1.5% (Requires $150,000 in Level 5 volume)
 * - Level 7: 1% (Requires $200,000 in Level 6 volume)
 */
export const processLevelIncome = async (dbClient, buyerId, depositAmount) => {
  const client = dbClient || pool;
  try {
    // 1. Fetch upline chain up to Level 7 using recursive CTE
    const uplineRes = await client.query(
      `
      WITH RECURSIVE upline_chain AS (
        SELECT 
          referrer_user_id AS sponsor_id,
          1 AS current_level
        FROM referrals
        WHERE referred_user_id = $1

        UNION ALL

        SELECT 
          r.referrer_user_id,
          uc.current_level + 1
        FROM referrals r
        JOIN upline_chain uc ON r.referred_user_id = uc.sponsor_id
        WHERE uc.current_level < 7
      )
      SELECT sponsor_id, current_level 
      FROM upline_chain 
      ORDER BY current_level ASC;
      `,
      [buyerId]
    );

    const uplines = uplineRes.rows;
    if (uplines.length === 0) return;

    // 2. Hardcoded configuration
    const levelConfigs = {
      1: { percentage: 5.0, targetVolume: 0 },
      2: { percentage: 4.0, targetVolume: 20000 },
      3: { percentage: 3.0, targetVolume: 40000 },
      4: { percentage: 2.5, targetVolume: 80000 },
      5: { percentage: 2.0, targetVolume: 100000 },
      6: { percentage: 1.5, targetVolume: 150000 },
      7: { percentage: 1.0, targetVolume: 200000 },
    };

    // 3. Process eligibility for each upline sponsor
    for (const upline of uplines) {
      const sponsorId = upline.sponsor_id;
      const levelNum = upline.current_level;
      const levelSetting = levelConfigs[levelNum];

      if (!levelSetting || levelSetting.percentage <= 0) continue;

      let isEligible = true;

      // Level 2+: Check if the sponsor's previous level downline volume meets target_volume
      if (levelNum > 1) {
        const requiredLevelCheck = levelNum - 1;

        const volRes = await client.query(
          `
          WITH RECURSIVE downline AS (
            SELECT referred_user_id AS id, 1 AS lvl
            FROM referrals
            WHERE referrer_user_id = $1

            UNION ALL

            SELECT r.referred_user_id, d.lvl + 1
            FROM referrals r
            JOIN downline d ON r.referrer_user_id = d.id
            WHERE d.lvl < 7
          )
          SELECT COALESCE(SUM(up.amount), 0) AS total_vol
          FROM downline d
          JOIN user_plans up ON up.user_id = d.id AND up.status IN ('active', 'completed')
          WHERE d.lvl = $2;
          `,
          [sponsorId, requiredLevelCheck]
        );

        const achievedVolume = Number(volRes.rows[0]?.total_vol || 0);

        if (achievedVolume < levelSetting.targetVolume) {
          isEligible = false; // Target not unlocked yet
        }
      }

      // 4. Record income if eligible
      if (isEligible) {
        const commissionAmount = (depositAmount * levelSetting.percentage) / 100;

        if (commissionAmount > 0) {
          await client.query(
            `
            INSERT INTO level_income (user_id, from_user_id, level, income_type, amount, created_at)
            VALUES ($1, $2, $3, 'level', $4, NOW())
            `,
            [sponsorId, buyerId, levelNum, commissionAmount]
          );
        }
      }
    }
  } catch (err) {
    console.error("processLevelIncome error:", err);
    throw err;
  }
};

/* GET ALL USERS (admin) */
/* GET ALL USERS (admin) */
export const getAllUsers = async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        u.id,
        u.user_code,
        u.name,
        u.email,
        u.phone,
        u.created_at,
        u.role,
        u.status AS login_status,

        -- Active Plan Status
        EXISTS (
          SELECT 1 FROM user_plans up 
          WHERE up.user_id = u.id AND up.status = 'active'
        ) AS has_active_plan,

        -- Total Deposit (Active & Completed plans)
        COALESCE((
          SELECT SUM(amount) 
          FROM user_plans 
          WHERE user_id = u.id AND status IN ('active', 'completed')
        ), 0) AS total_deposit,

        -- Level Income
        COALESCE((
          SELECT SUM(amount) 
          FROM level_income 
          WHERE user_id = u.id AND income_type = 'level'
        ), 0) AS level_income,

        -- Direct Income
        COALESCE((
          SELECT SUM(amount) 
          FROM level_income 
          WHERE user_id = u.id AND income_type IN ('direct', 'plan_direct')
        ), 0) AS direct_income,

        -- ROI Income
        COALESCE((
          SELECT SUM(amount) 
          FROM roi_transactions 
          WHERE user_id = u.id
        ), 0) AS roi_income,

        -- Total Withdrawals (Non-rejected, to calculate accurate wallet balance)
        COALESCE((
          SELECT SUM(amount) 
          FROM withdrawals 
          WHERE user_id = u.id AND status != 'rejected'
        ), 0) AS total_withdrawn

      FROM users u
      ORDER BY u.id DESC
    `);

    // Calculate Wallet Balance & Avg Coin on the server
    const usersWithFinancials = result.rows.map((u) => {
      const totalDeposit = Number(u.total_deposit || 0);
      const levelIncome = Number(u.level_income || 0);
      const directIncome = Number(u.direct_income || 0);
      const roiIncome = Number(u.roi_income || 0);
      const totalWithdrawn = Number(u.total_withdrawn || 0);

      // Wallet Balance = Total Earned (Level + Direct + ROI) - Withdrawn
      const walletBalance = Math.max(0, (levelIncome + directIncome + roiIncome) - totalWithdrawn);
      const avgCoin = walletBalance / 25;

      return {
        ...u,
        total_deposit: totalDeposit,
        level_income: levelIncome,
        direct_income: directIncome,
        roi_income: roiIncome,
        wallet_balance: walletBalance,
        avg_coin: avgCoin,
      };
    });

    res.json(usersWithFinancials);
  } catch (error) {
    console.error("getAllUsers error:", error);
    res.status(500).json({ error: error.message });
  }
};

/* UPDATE STATUS (admin) */
export const updateUserStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    await pool.query("UPDATE users SET status = $1 WHERE id = $2", [status, id]);

    res.json({ message: "Status updated" });
  } catch (err) {
    console.error("updateUserStatus error:", err);
    res.status(500).json({ error: err.message });
  }
};

/* UPDATE USER (admin) */
export const updateUser = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, email, phone } = req.body;

    const result = await pool.query(
      "UPDATE users SET name=$1, email=$2, phone=$3 WHERE id=$4 RETURNING id, name, email, phone",
      [name, email, phone || "", id]
    );

    if (!result.rows[0]) {
      return res.status(404).json({ message: "User not found" });
    }

    res.json({ message: "User updated", user: result.rows[0] });
  } catch (err) {
    console.error("updateUser error:", err);
    res.status(500).json({ error: err.message });
  }
};

/* DELETE USER (admin) */
export const deleteUser = async (req, res) => {
  try {
    const { id } = req.params;

    await pool.query("BEGIN");

    // 🔥 DELETE ALL DEPENDENCIES FIRST
    await pool.query("DELETE FROM roi_transactions WHERE user_id=$1", [id]);
    await pool.query("DELETE FROM level_income WHERE user_id=$1 OR from_user_id=$1", [id]);
    await pool.query("DELETE FROM user_plans WHERE user_id=$1", [id]);
    await pool.query("DELETE FROM withdrawals WHERE user_id=$1", [id]);
    await pool.query("DELETE FROM bank_details WHERE user_id=$1", [id]);
    await pool.query("DELETE FROM support_tickets WHERE user_id=$1", [id]);

    // ✅ FINALLY DELETE USER
    await pool.query("DELETE FROM users WHERE id=$1", [id]);

    await pool.query("COMMIT");

    res.json({ message: "User deleted successfully" });

  } catch (err) {
    await pool.query("ROLLBACK");
    console.error("deleteUser error:", err);
    res.status(500).json({ error: err.message });
  }
};

/* GET MY PROFILE */
export const getMyProfile = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const result = await pool.query(
      `SELECT id, name, lastname, email, phone, user_code, wallet_address
       FROM users WHERE id = $1`,
      [userId]
    );

    if (!result.rows[0]) return res.status(404).json({ message: "User not found" });

    res.json(result.rows[0]);
  } catch (err) {
    console.error("getMyProfile error:", err);
    res.status(500).json({ error: err.message });
  }
};

/* UPDATE MY PROFILE */
export const updateMyProfile = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { name, lastname, email, phone, wallet_address } = req.body;

    if (!name || !email) {
      return res.status(400).json({ message: "Name and email required" });
    }

    // ✅ CHECK EMAIL ALREADY EXISTS (IMPORTANT)
    const existing = await pool.query(
      "SELECT id FROM users WHERE email = $1 AND id != $2",
      [email, userId]
    );

    if (existing.rows.length > 0) {
      return res.status(400).json({ message: "Email already in use" });
    }

    const result = await pool.query(
      `UPDATE users 
   SET name=$1, lastname=$2, email=$3, phone=$4, wallet_address=$5
   WHERE id=$6 
   RETURNING *`,
      [name, lastname, email, phone || "", wallet_address || "", userId]
    );

    res.json({
      message: "Profile updated",
      user: result.rows[0],
    });

  } catch (err) {
    console.error("UPDATE PROFILE ERROR:", err); // 🔥 SEE REAL ERROR
    res.status(500).json({ error: err.message });
  }
};

/* CHANGE PASSWORD */
export const changePassword = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: "Both current and new password required" });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ message: "New password must be at least 6 characters" });
    }

    const result = await pool.query("SELECT password FROM users WHERE id=$1", [userId]);
    const row = result.rows[0];

    if (!row) {
      return res.status(404).json({ message: "User not found" });
    }

    const isMatch = await bcrypt.compare(currentPassword, row.password);
    if (!isMatch) {
      return res.status(400).json({ message: "Current password incorrect" });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await pool.query("UPDATE users SET password=$1 WHERE id=$2", [hashedPassword, userId]);

    res.json({ message: "Password updated" });
  } catch (err) {
    console.error("changePassword error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getAllReferrals = async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        r.id,
        r.level,
        r.created_at,

        ref.name AS referrer_name,
        ref.lastname AS referrer_lastname,
        ref.phone AS referrer_phone,
        ref.user_code AS referrer_code,

        des.name AS referred_name,
        des.lastname AS referred_lastname,
        des.phone AS referred_phone,
        des.user_code AS referred_code

      FROM referrals r
      JOIN users ref ON ref.id = r.referrer_user_id
      JOIN users des ON des.id = r.referred_user_id

      ORDER BY r.created_at DESC
    `);

    res.json(result.rows);
  } catch (err) {
    console.error("getAllReferrals error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const addBankDetails = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const {
      accountHolderName,
      bankName,
      accountNumber,
      ifscCode,
      branch
    } = req.body;

    if (!accountHolderName || !accountNumber) {
      return res.status(400).json({ message: "Required fields missing" });
    }

    // ✅ INSERT: Added explicit status ('Pending') and created_at (NOW())
    await pool.query(
      `INSERT INTO bank_details 
      (user_id, account_holder_name, bank_name, account_number, ifsc_code, branch, status, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, 'Pending', NOW())`,
      [
        userId,
        accountHolderName,
        bankName || "",
        accountNumber,
        ifscCode || "",
        branch || ""
      ]
    );

    res.json({ message: "Bank details added" });

  } catch (err) {
    console.error("ADD BANK ERROR:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getAllBankDetails = async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        b.id,
        b.user_id,
        u.name AS username,
        b.account_holder_name,
        b.bank_name,
        b.account_number,
        b.ifsc_code,
        b.branch,
        b.upi_id,
        b.gpay_number,
        b.status,
        b.created_at
      FROM bank_details b
      JOIN users u ON b.user_id = u.id
      ORDER BY b.created_at DESC
    `);

    res.json(result.rows);

  } catch (err) {
    console.error("getAllBankDetails error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const updateBankStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    await pool.query(
      "UPDATE bank_details SET status=$1 WHERE id=$2",
      [status, id]
    );

    res.json({ message: "Status updated" });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

export const deleteBank = async (req, res) => {
  try {
    const { id } = req.params;

    await pool.query("DELETE FROM bank_details WHERE id=$1", [id]);

    res.json({ message: "Deleted" });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// user bank
export const getMyBankDetails = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pool.query(
      "SELECT * FROM bank_details WHERE user_id=$1 LIMIT 1",
      [userId]
    );

    res.json(result.rows[0] || null);

  } catch (err) {
    console.error("getMyBankDetails error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const saveMyBankDetails = async (req, res) => {
  try {
    const userId = req.user.id;

    const {
      accountHolderName,
      bankName,
      accountNumber,
      ifscCode,
      branch,
      upiId,
      gpayNumber,
    } = req.body;

    if (!accountHolderName || !accountNumber) {
      return res.status(400).json({ message: "Required fields missing" });
    }

    const existing = await pool.query(
      "SELECT id FROM bank_details WHERE user_id=$1",
      [userId]
    );

    if (existing.rows.length > 0) {
      // ✅ UPDATE: Preserves/sets timestamp with COALESCE(created_at, NOW()) and sets status back to 'Pending'
      await pool.query(
        `UPDATE bank_details 
         SET account_holder_name=$1, 
             bank_name=$2, 
             account_number=$3, 
             ifsc_code=$4, 
             branch=$5, 
             upi_id=$6, 
             gpay_number=$7,
             status='Pending',
             created_at=COALESCE(created_at, NOW())
         WHERE user_id=$8`,
        [
          accountHolderName,
          bankName,
          accountNumber,
          ifscCode,
          branch,
          upiId,
          gpayNumber,
          userId,
        ]
      );
    } else {
      // ✅ INSERT: Explicitly populates created_at with NOW() and status as 'Pending'
      await pool.query(
        `INSERT INTO bank_details 
         (user_id, account_holder_name, bank_name, account_number, ifsc_code, branch, upi_id, gpay_number, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Pending', NOW())`,
        [
          userId,
          accountHolderName,
          bankName,
          accountNumber,
          ifscCode,
          branch,
          upiId,
          gpayNumber,
        ]
      );
    }

    res.json({ message: "Bank details saved and submitted for approval" });
  } catch (err) {
    console.error("saveMyBankDetails error:", err);
    res.status(500).json({ error: err.message });
  }
};

// CREATE TICKET (FIXED FOR LIVE RAILWAY DB NULL DEFAULTS)
export const createTicket = async (req, res) => {
  try {
    const userId = req.user.id;
    const { shortDesc, description } = req.body;

    if (!shortDesc || !description) {
      return res.status(400).json({ message: "All fields required" });
    }

    const ticketId = "TKT" + Math.floor(100000 + Math.random() * 900000);

    // Explicitly inserting 'open' and NOW() so live DB doesn't save them as NULL!
    const result = await pool.query(
      `INSERT INTO support_tickets 
      (user_id, ticket_id, short_desc, description, status, created_at)
      VALUES ($1, $2, $3, $4, 'open', NOW())
      RETURNING *`,
      [userId, ticketId, shortDesc, description]
    );

    res.json(result.rows[0]);

  } catch (err) {
    console.error("createTicket error:", err);
    res.status(500).json({ error: err.message });
  }
};

// GET MY TICKETS
export const getMyTickets = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pool.query(
      `SELECT * FROM support_tickets 
       WHERE user_id=$1 
       ORDER BY created_at DESC`,
      [userId]
    );

    res.json(result.rows);

  } catch (err) {
    console.error("getMyTickets error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getAllTickets = async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        t.id,
        t.ticket_id,
        t.short_desc,
        t.status,
        t.created_at,
        u.name AS username
      FROM support_tickets t
      JOIN users u ON t.user_id = u.id
      ORDER BY t.created_at DESC
    `);

    res.json(result.rows);

  } catch (err) {
    console.error("getAllTickets error:", err);
    res.status(500).json({ error: err.message });
  }
};

// UPDATE TICKET STATUS (ADMIN)
export const updateTicketStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ message: "Status required" });
    }

    await pool.query(
      "UPDATE support_tickets SET status=$1 WHERE id=$2",
      [status, id]
    );

    res.json({ message: "Ticket status updated" });

  } catch (err) {
    console.error("updateTicketStatus error:", err);
    res.status(500).json({ error: err.message });
  }
};

// user reffral
export const getMyReferrals = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pool.query(
      `
      WITH RECURSIVE referral_network AS (

        -- LEVEL 1
        SELECT
          r.referred_user_id,
          1 AS level
        FROM referrals r
        WHERE r.referrer_user_id = $1

        UNION ALL

        -- NEXT LEVELS
        SELECT
          r.referred_user_id,
          rn.level + 1
        FROM referrals r
        INNER JOIN referral_network rn
          ON r.referrer_user_id = rn.referred_user_id

      )

      SELECT
        u.id,
        u.name AS username,
        u.lastname,
        u.phone,
        u.user_code,
        rn.level,
        u.created_at

      FROM referral_network rn

      JOIN users u
        ON u.id = rn.referred_user_id

      ORDER BY rn.level ASC, u.created_at DESC
      `,
      [userId]
    );

    res.json(
      result.rows.map((row) => ({
        id: row.id,
        username: row.username,
        lastname: row.lastname || "-",
        phone: row.phone || "-",
        user_code: row.user_code,
        level: Number(row.level),
        created_at: row.created_at,
      }))
    );

  } catch (err) {
    console.error("getMyReferrals error:", err);
    res.status(500).json({ error: err.message });
  }
};

// ================= GET MY NETWORK TREE =================
export const getMyNetwork = async (req, res) => {
  try {
    const userId = req.user.id;

    // get root user
    const rootRes = await pool.query(
      `SELECT id, name, lastname, user_code FROM users WHERE id=$1`,
      [userId]
    );

    const rootUser = rootRes.rows[0];

    if (!rootUser) {
      return res.status(404).json({ message: "User not found" });
    }

    // ✅ NOW THIS RETURNS DEPOSIT AMOUNT FROM user_plans
    const getWallet = async (uid) => {
      const result = await pool.query(
        `
        SELECT COALESCE(SUM(amount), 0) AS deposit
        FROM user_plans
        WHERE user_id = $1
        `,
        [uid]
      );

      return Number(result.rows[0].deposit || 0);
    };

    // recursive build using referrals table
    const buildTree = async (parentId) => {
      const result = await pool.query(
        `
        SELECT u.id, u.name, u.lastname, u.user_code
        FROM referrals r
        JOIN users u ON u.id = r.referred_user_id
        WHERE r.referrer_user_id = $1
        `,
        [parentId]
      );

      return Promise.all(
        result.rows.map(async (child) => ({
          name: child.name,
          lastname: child.lastname,
          id: child.id,
          user_code: child.user_code,
          wallet: await getWallet(child.id),
          children: await buildTree(child.id),
        }))
      );
    };

    const tree = {
      name: rootUser.name,
      lastname: rootUser.lastname,
      id: rootUser.id,
      user_code: rootUser.user_code,
      wallet: await getWallet(userId),
      children: await buildTree(userId),
    };

    res.json(tree);
  } catch (err) {
    console.error("getMyNetwork error:", err);
    res.status(500).json({ error: err.message });
  }
};

// GET ALL USERS (for dropdown)
export const getUsersForDropdown = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, user_code FROM users ORDER BY name ASC`
    );

    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// GET ALL PLANS (for dropdown)
export const getPlansForDropdown = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name FROM plans ORDER BY name ASC`
    );

    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

export const getMyDirectIncome = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pool.query(
      `
      SELECT 
        li.id,
        u_from.name AS from_name,
        u_from.lastname AS from_lastname,
        u_from.user_code AS from_code,

        u_to.name AS to_name,
        u_to.lastname AS to_lastname,
        u_to.user_code AS to_code,

        li.income_type,
        li.amount,
        li.created_at

      FROM level_income li

      JOIN users u_from ON u_from.id = li.from_user_id
      JOIN users u_to ON u_to.id = li.user_id

      WHERE li.user_id = $1
      AND li.income_type IN ('direct','plan_direct')

      ORDER BY li.created_at DESC
      `,
      [userId]
    );

    const data = result.rows.map((item) => ({
      id: item.id,
      from: `${item.from_name} ${item.from_lastname}`,
      fromId: item.from_code,
      to: `${item.to_name} ${item.to_lastname}`,
      toId: item.to_code,
      type: item.income_type,
      amount: Number(item.amount).toFixed(2),
      date: item.created_at,
    }));

    res.json(data);

  } catch (err) {
    console.error("getMyDirectIncome error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getMyLevelIncome = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pool.query(
      `
      SELECT 
        li.id,
        li.level,

        u_from.name AS from_name,
        u_from.lastname AS from_lastname,
        u_from.user_code AS from_code,

        u_to.name AS to_name,
        u_to.lastname AS to_lastname,
        u_to.user_code AS to_code,

        li.amount,
        li.created_at

      FROM level_income li

      JOIN users u_from ON u_from.id = li.from_user_id
      JOIN users u_to ON u_to.id = li.user_id

      WHERE li.user_id = $1
      AND li.income_type = 'level'

      ORDER BY li.created_at DESC
      `,
      [userId]
    );

    const data = result.rows.map((item) => ({
      id: item.id,
      from: `${item.from_name} ${item.from_lastname}`,
      fromId: item.from_code,
      to: `${item.to_name} ${item.to_lastname}`,
      toId: item.to_code,
      type: `Level ${item.level}`,
      amount: Number(item.amount).toFixed(2),
      date: item.created_at,
    }));

    res.json(data);

  } catch (err) {
    console.error("getMyLevelIncome error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getMyDepositStats = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pool.query(
      `
      SELECT 
        COUNT(*) AS total_count,
        COALESCE(SUM(amount), 0) AS total_amount,

        -- ✅ FINAL CORRECT LOGIC
        COALESCE(SUM(
          CASE
            -- 🔥 NEW DATA (DIVISION)
            WHEN staking_return IS NOT NULL AND staking_return > 0 
              THEN staking_return

            -- 🔥 OLD DATA (MULTIPLIER)
            WHEN staking_multiplier IS NOT NULL 
              THEN amount * staking_multiplier

            -- 🔥 SAFETY FALLBACK
            ELSE amount * 1.667
          END
        ), 0) AS total_staking,

        COUNT(*) FILTER (WHERE DATE(created_at) = CURRENT_DATE) AS today_count,

        COALESCE(SUM(amount) FILTER (
          WHERE DATE(created_at) = CURRENT_DATE
        ), 0) AS today_amount

      FROM user_plans
      WHERE user_id = $1
      AND status IN ('active', 'completed')
      `,
      [userId]
    );

    res.json({
      total_count: Number(result.rows[0].total_count),
      total_amount: Number(result.rows[0].total_amount),
      total_staking: Number(result.rows[0].total_staking),
      today_count: Number(result.rows[0].today_count),
      today_amount: Number(result.rows[0].today_amount),
    });

  } catch (err) {
    console.error("deposit stats error:", err);
    res.status(500).json({ error: err.message });
  }
};

// admin direct income
export const getAllDirectIncome = async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        li.id,
        li.amount AS income,
        li.income_type AS type,
        li.created_at,

        u_from.name || ' ' || u_from.lastname AS from_user,
        u_to.name || ' ' || u_to.lastname AS to_user

      FROM level_income li

      JOIN users u_from 
        ON u_from.id = li.from_user_id

      JOIN users u_to 
        ON u_to.id = li.user_id

      WHERE li.income_type IN ('direct','plan_direct')

      ORDER BY li.id DESC
    `);

    res.json(result.rows);

  } catch (err) {
    console.error("getAllDirectIncome error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getAllLevelIncome = async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        li.id,
        li.level,
        li.amount AS income,
        li.created_at,

        -- FROM USER (who generated income)
        u_from.name AS from_name,
        u_from.lastname AS from_lastname,
        u_from.user_code AS from_code,

        -- TO USER (who received income)
        u_to.name,
        u_to.lastname,
        u_to.user_code

      FROM level_income li

      JOIN users u_from 
        ON u_from.id = li.from_user_id

      JOIN users u_to 
        ON u_to.id = li.user_id

      WHERE li.income_type = 'level'  -- ✅ ONLY LEVEL

      ORDER BY li.id DESC
    `);

    res.json(result.rows);

  } catch (err) {
    console.error("getAllLevelIncome error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getAdminDashboard = async (req, res) => {
  try {
    /* ================= USERS ================= */
    const usersRes = await pool.query(`
      SELECT 
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE status = true) AS active,
        COUNT(*) FILTER (WHERE status = false) AS inactive
      FROM users
    `);

    /* ================= DEPOSITS & STAKING ================= */
    const depositRes = await pool.query(`
      SELECT
        COUNT(*) AS total_count,
        COALESCE(SUM(amount),0) AS total_amount,
        COALESCE(SUM(
          CASE
            WHEN staking_return IS NOT NULL AND staking_return > 0 
              THEN staking_return
            WHEN staking_multiplier IS NOT NULL 
              THEN amount * staking_multiplier
            ELSE amount * 1.667
          END
        ), 0) AS total_staking,
        COUNT(*) FILTER (WHERE DATE(created_at) = CURRENT_DATE) AS today_count,
        COALESCE(SUM(amount) FILTER (WHERE DATE(created_at) = CURRENT_DATE),0) AS today_amount
      FROM user_plans
      WHERE status IN ('active', 'completed')
    `);

    /* ================= WITHDRAW ================= */
    const withdrawRes = await pool.query(`
      SELECT
        COUNT(*) AS total_count,
        COALESCE(SUM(amount),0) AS total_amount,
        COUNT(*) FILTER (WHERE status = 'pending') AS pending
      FROM withdrawals
    `);

    /* ================= ROI INCOME ================= */
    const roiRes = await pool.query(`
      SELECT COALESCE(SUM(amount),0) AS total
      FROM roi_transactions
    `);

    /* ================= DIRECT INCOME ================= */
    const directRes = await pool.query(`
      SELECT COALESCE(SUM(amount),0) AS total
      FROM level_income
      WHERE income_type IN ('direct','plan_direct')
    `);

    /* ================= LEVEL INCOME ================= */
    const levelRes = await pool.query(`
      SELECT COALESCE(SUM(amount),0) AS total
      FROM level_income
      WHERE income_type = 'level'
    `);

    /* ================= TICKETS ================= */
    const ticketRes = await pool.query(`
      SELECT 
        COUNT(*) FILTER (WHERE status='open') AS open,
        COUNT(*) FILTER (WHERE status='in_progress') AS progress,
        COUNT(*) FILTER (WHERE status='closed') AS closed
      FROM support_tickets
    `);

    res.json({
      users: {
        total: Number(usersRes.rows[0].total),
        active: Number(usersRes.rows[0].active),
        inactive: Number(usersRes.rows[0].inactive),
      },

      deposits: {
        total_count: Number(depositRes.rows[0].total_count),
        total_amount: Number(depositRes.rows[0].total_amount).toFixed(2),
        total_staking: Number(depositRes.rows[0].total_staking).toFixed(2),
        today_count: Number(depositRes.rows[0].today_count),
        today_amount: Number(depositRes.rows[0].today_amount).toFixed(2),
      },

      withdrawals: {
        total_count: Number(withdrawRes.rows[0].total_count),
        total_amount: Number(withdrawRes.rows[0].total_amount).toFixed(2),
        pending: Number(withdrawRes.rows[0].pending),
      },

      income: {
        roi: Number(roiRes.rows[0].total).toFixed(2),
        direct: Number(directRes.rows[0].total).toFixed(2),
        level: Number(levelRes.rows[0].total).toFixed(2),
      },

      tickets: {
        open: Number(ticketRes.rows[0].open),
        progress: Number(ticketRes.rows[0].progress),
        closed: Number(ticketRes.rows[0].closed),
      }
    });
  } catch (err) {
    console.error("getAdminDashboard error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getAdminWallet = async (req, res) => {
  try {
    const roiRes = await pool.query(`
  SELECT COALESCE(SUM(amount),0) AS total 
  FROM roi_transactions
`);

    const roi = Number(roiRes.rows[0].total);

    const incomeRes = await pool.query(`
      WITH RECURSIVE referral_tree AS (
        SELECT id, user_code, 1 AS level
        FROM users
        WHERE referred_by IS NOT NULL

        UNION ALL

        SELECT u.id, u.user_code, rt.level + 1
        FROM users u
        JOIN referral_tree rt ON u.referred_by = rt.user_code
      )
      SELECT 
        rt.level,
        p.amount,
        lc.percentage,
        (p.amount * lc.percentage / 100) AS income
      FROM referral_tree rt
      LEFT JOIN user_plans p ON p.user_id = rt.id
      LEFT JOIN level_config lc ON lc.level = rt.level AND lc.status = true
    `);

    let direct = 0;
    let level = 0;

    incomeRes.rows.forEach((row) => {
      const inc = Number(row.income || 0);
      if (row.level === 1) direct += inc;
      else level += inc;
    });

    const total = roi + direct + level;

    res.json({
      roi,
      direct,
      level,
      total,
    });
  } catch (err) {
    console.error("admin wallet error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getMyTeamBusiness = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await pool.query(
      `
      WITH RECURSIVE team(id) AS (

        -- ✅ ROOT (force bigint)
        SELECT id::bigint
        FROM users
        WHERE id = $1

        UNION ALL

        -- ✅ CHILDREN (already bigint, but keep consistent)
        SELECT r.referred_user_id::bigint
        FROM referrals r
        JOIN team t ON t.id = r.referrer_user_id::bigint

      )

      SELECT
        COALESCE(SUM(up.amount), 0) AS total_business,

        COALESCE(
          SUM(up.amount) FILTER (
            WHERE DATE(up.created_at) = CURRENT_DATE
          ),
          0
        ) AS today_business

      FROM user_plans up

      WHERE up.user_id IN (
        SELECT DISTINCT id FROM team WHERE id <> $1
      )
      `,
      [userId]
    );

    res.json({
      teamBusiness: Number(result.rows[0].total_business || 0),
      todayBusiness: Number(result.rows[0].today_business || 0),
    });

  } catch (err) {
    console.error("getMyTeamBusiness error:", err);
    res.status(500).json({ error: err.message });
  }
};

export const getStakingMultiplier = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT value FROM system_settings WHERE key = 'staking_multiplier'`
    );

    res.json({
      multiplier: Number(result.rows[0]?.value || 1.667),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

export const updateStakingMultiplier = async (req, res) => {
  try {
    const { multiplier } = req.body;

    if (!multiplier || isNaN(multiplier)) {
      return res.status(400).json({ message: "Invalid multiplier" });
    }

    await pool.query(
      `
      INSERT INTO system_settings (key, value)
      VALUES ('staking_multiplier', $1)
      ON CONFLICT (key)
      DO UPDATE SET value = EXCLUDED.value
      `,
      [multiplier]
    );

    res.json({ message: "Multiplier updated successfully" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

export const getStakingDivisor = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT value FROM system_settings WHERE key = 'staking_divisor'`
    );

    res.json({
      divisor: Number(result.rows[0]?.value || 7),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

export const updateStakingDivisor = async (req, res) => {
  try {
    const { divisor } = req.body;

    if (!divisor || isNaN(divisor) || Number(divisor) <= 0) {
      return res.status(400).json({ message: "Invalid divisor" });
    }

    await pool.query(
      `
      INSERT INTO system_settings (key, value)
      VALUES ('staking_divisor', $1)
      ON CONFLICT (key)
      DO UPDATE SET value = EXCLUDED.value
      `,
      [Number(divisor)]
    );

    res.json({ message: "Divisor updated successfully" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

/* ================= REFERRAL REWARD TIERS & ACHIEVERS (BY LEVEL) ================= */

async function ensureRewardTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS referral_reward_tiers (
        id SERIAL PRIMARY KEY,
        target_volume NUMERIC(12,2) NOT NULL,
        tour_name VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

// Get all unique reward tiers sorted by target volume (Levels 1 to 7)
export const getReferralRewardTiers = async (req, res) => {
  try {
    await ensureRewardTable();
    const result = await pool.query(
      `SELECT DISTINCT ON (target_volume) * FROM referral_reward_tiers ORDER BY target_volume ASC, id ASC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error("getReferralRewardTiers error:", err);
    res.status(500).json({ error: err.message });
  }
};

// Add new reward tier (Admin)
export const addReferralRewardTier = async (req, res) => {
  try {
    await ensureRewardTable();
    const { target_volume, tour_name } = req.body;
    if (!target_volume || !tour_name) {
      return res.status(400).json({ message: "Target volume and tour name are required" });
    }

    const result = await pool.query(
      `INSERT INTO referral_reward_tiers (target_volume, tour_name) VALUES ($1, $2) RETURNING *`,
      [target_volume, tour_name]
    );

    res.json({ message: "Reward tier added successfully", tier: result.rows[0] });
  } catch (err) {
    console.error("addReferralRewardTier error:", err);
    res.status(500).json({ error: err.message });
  }
};

// Update reward tier (Admin)
export const updateReferralRewardTier = async (req, res) => {
  try {
    const { id } = req.params;
    const { target_volume, tour_name } = req.body;

    const result = await pool.query(
      `UPDATE referral_reward_tiers SET target_volume = $1, tour_name = $2 WHERE id = $3 RETURNING *`,
      [target_volume, tour_name, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Tier not found" });
    }

    res.json({ message: "Reward tier updated successfully", tier: result.rows[0] });
  } catch (err) {
    console.error("updateReferralRewardTier error:", err);
    res.status(500).json({ error: err.message });
  }
};

// Delete reward tier (Admin)
export const deleteReferralRewardTier = async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query(`DELETE FROM referral_reward_tiers WHERE id = $1`, [id]);
    res.json({ message: "Reward tier deleted successfully" });
  } catch (err) {
    console.error("deleteReferralRewardTier error:", err);
    res.status(500).json({ error: err.message });
  }
};

// Get list of users who achieved tour rewards mapped by level volume (Admin)
export const getReferralRewardAchievers = async (req, res) => {
  try {
    await ensureRewardTable();

    // Calculate volume per user per level using recursive CTE
    const query = `
      WITH RECURSIVE referral_network AS (
        SELECT 
          referrer_user_id AS main_user_id, 
          referred_user_id AS user_id, 
          1 AS level
        FROM referrals
        
        UNION ALL
        
        SELECT 
          rn.main_user_id, 
          r.referred_user_id, 
          rn.level + 1
        FROM referrals r
        JOIN referral_network rn ON r.referrer_user_id = rn.user_id
        WHERE rn.level < 7
      ),
      level_volumes AS (
        SELECT 
          rn.main_user_id,
          rn.level,
          COALESCE(SUM(up.amount), 0) AS volume
        FROM referral_network rn
        JOIN user_plans up ON up.user_id = rn.user_id AND up.status IN ('active', 'completed')
        GROUP BY rn.main_user_id, rn.level
      ),
      sorted_tiers AS (
        SELECT id, target_volume, tour_name, 
               ROW_NUMBER() OVER (ORDER BY target_volume ASC, id ASC) AS tier_level
        FROM (SELECT DISTINCT ON (target_volume) * FROM referral_reward_tiers ORDER BY target_volume ASC, id ASC) t
      )
      SELECT 
        u.id,
        u.name,
        u.lastname,
        u.user_code,
        u.email,
        u.phone,
        lv.volume AS total_direct_volume,
        st.tour_name AS unlocked_tour,
        lv.level AS achieved_level
      FROM level_volumes lv
      JOIN sorted_tiers st ON lv.level = st.tier_level AND lv.volume >= st.target_volume
      JOIN users u ON u.id = lv.main_user_id
      ORDER BY lv.volume DESC;
    `;

    const result = await pool.query(query);
    res.json(result.rows);
  } catch (err) {
    console.error("getReferralRewardAchievers error:", err);
    res.status(500).json({ error: err.message });
  }
};

// Get reward tiers for users to view
export const getUserRewardTiers = async (req, res) => {
  try {
    await ensureRewardTable();
    const result = await pool.query(
      `SELECT DISTINCT ON (target_volume) * FROM referral_reward_tiers ORDER BY target_volume ASC, id ASC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error("getUserRewardTiers error:", err);
    res.status(500).json({ error: err.message });
  }
};

// Get individual user's tour reward progress level-by-level
export const getMyRewardProgress = async (req, res) => {
  try {
    await ensureRewardTable();
    const userId = req.user.id;

    // Get volume for each level (1 to 7) for the logged-in user
    const volRes = await pool.query(
      `
      WITH RECURSIVE referral_network AS (
        SELECT 
          referred_user_id AS user_id, 
          1 AS level
        FROM referrals
        WHERE referrer_user_id = $1
        
        UNION ALL
        
        SELECT 
          r.referred_user_id, 
          rn.level + 1
        FROM referrals r
        JOIN referral_network rn ON r.referrer_user_id = rn.user_id
        WHERE rn.level < 7
      )
      SELECT 
        rn.level,
        COALESCE(SUM(up.amount), 0) AS volume
      FROM referral_network rn
      LEFT JOIN user_plans up ON up.user_id = rn.user_id AND up.status IN ('active', 'completed')
      GROUP BY rn.level
      ORDER BY rn.level ASC;
      `,
      [userId]
    );

    // Map volume by level (e.g., levelVolumes[1] = volume at level 1)
    const levelVolumes = {};
    volRes.rows.forEach((row) => {
      levelVolumes[Number(row.level)] = Number(row.volume);
    });

    // Fetch sorted unique tiers
    const tiersRes = await pool.query(
      `SELECT DISTINCT ON (target_volume) * FROM referral_reward_tiers ORDER BY target_volume ASC, id ASC`
    );
    const tiers = tiersRes.rows;

    // Attach level-specific volume and achievement status to each tier
    const evaluatedTiers = tiers.map((tier, index) => {
      const tierLevel = index + 1; // Tier 1 corresponds to Level 1, Tier 2 to Level 2, etc.
      const currentLevelVolume = levelVolumes[tierLevel] || 0;
      const targetVol = Number(tier.target_volume);
      const isAchieved = currentLevelVolume >= targetVol;

      return {
        ...tier,
        level: tierLevel,
        currentVolume: currentLevelVolume,
        isAchieved,
      };
    });

    res.json({
      tiers: evaluatedTiers,
    });
  } catch (err) {
    console.error("getMyRewardProgress error:", err);
    res.status(500).json({ error: err.message });
  }
};