import express from "express";
import { verifyToken, isAdmin } from "../middleware/authMiddleware.js";
import {
  buyPlan,
  getUserPlans,
  getAllUserPlans,
  getROIHistory,
  getUserDeposits,
  getAllROI,
  getAllTransactions,
  getAllTransactionsAdmin,
  deleteUserPlan,
  updateUserPlanStatus,
  getMyTotalROI,
  getPendingUserPlanRequests,
  approveUserPlanRequest,
  updateUserPlan,
  rejectUserPlanRequest,
} from "../controllers/userPlanController.js";

const router = express.Router();

// user routes
router.post("/buy", verifyToken, buyPlan);
router.get("/my", verifyToken, getUserPlans);
router.get("/roi-history", verifyToken, getROIHistory);
router.get("/my-total-roi", verifyToken, getMyTotalROI);
router.get("/deposits", verifyToken, getUserDeposits);
router.get("/transactions", verifyToken, getAllTransactions);

// admin routes
router.get("/all", verifyToken, isAdmin, getAllUserPlans);
router.get("/roi-all", verifyToken, isAdmin, getAllROI);
router.get("/transactions-all", verifyToken, isAdmin, getAllTransactionsAdmin);
router.get("/requests", verifyToken, isAdmin, getPendingUserPlanRequests);
router.put("/:id/status", verifyToken, isAdmin, updateUserPlanStatus);
router.put("/:id/approve", verifyToken, isAdmin, approveUserPlanRequest);
router.put("/:id/reject", verifyToken, isAdmin, rejectUserPlanRequest);
router.put("/:id", verifyToken, isAdmin, updateUserPlan);
router.delete("/:id", verifyToken, isAdmin, deleteUserPlan);

export default router;
