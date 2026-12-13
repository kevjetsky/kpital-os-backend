import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { accountRateLimiter } from "../middleware/rateLimiter.js";
import * as tax from "../controllers/taxController.js";
import * as planner from "../tax/handlers.js";

const router = Router();

// The receipts download reads every photo from storage; one at a time is plenty.
const receiptsLimiter = accountRateLimiter({ limit: 6, message: "Too many receipt downloads. Wait a minute and try again." });

router.get("/liability", requireAuth, tax.liability);
router.get("/year-end", requireAuth, tax.yearEnd);
router.post("/remittances", requireAuth, tax.createRemittance);
router.delete("/remittances/:id", requireAuth, tax.deleteRemittance);

router.get("/due", requireAuth, planner.due);
router.get("/overview", requireAuth, planner.overview);
router.get("/profile", requireAuth, planner.profile);
router.put("/profile", requireAuth, planner.saveProfile);
router.get("/mileage", requireAuth, planner.mileage);
router.post("/federal-payments", requireAuth, planner.createFederalPayment);
router.delete("/federal-payments/:id", requireAuth, planner.deleteFederalPayment);
router.get("/expense-review", requireAuth, planner.expenseReview);
router.post("/expense-review", requireAuth, planner.applyExpenseReview);
router.post("/expense-review/:id/move-to-federal", requireAuth, planner.moveExpenseToFederal);
router.get("/receipts.zip", requireAuth, receiptsLimiter, planner.receiptsZip);

export default router;
