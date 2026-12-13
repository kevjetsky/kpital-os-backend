import mongoose from "mongoose";
import { tenantGuard } from "./tenantGuard.js";

const entrySchema = new mongoose.Schema(
  {
    // Owning account (the Settings _id). Every query must be scoped by this;
    // without it one business would read another's financial records.
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    date: { type: Date, required: true },
    type: {
      type: String,
      required: true,
      enum: ["Sales", "Repair", "Expenses", "Refund", "Payroll", "Owner Draw"]
    },
    description: { type: String, default: "", trim: true },
    // INV-1001 style, on records billed to a customer (sales, repairs, refunds).
    invoiceNumber: { type: String, default: "", trim: true },
    // What was charged, line by line. `income` is always their total; a record
    // saved before line items existed has none and reads as one line.
    items: [
      {
        _id: false,
        productServiceOptionId: { type: mongoose.Schema.Types.ObjectId, default: null },
        name: { type: String, required: true, trim: true },
        optionType: { type: String, enum: ["", "product", "service"], default: "" },
        quantity: { type: Number, required: true, default: 1 },
        unitPrice: { type: Number, required: true, default: 0 }
      }
    ],
    // The customer's device, for repairs: identifies it for warranty claims and
    // keeps its repair history.
    deviceModel: { type: String, default: "", trim: true },
    deviceSerial: { type: String, default: "", trim: true, uppercase: true },
    problemReported: { type: String, default: "", trim: true },
    deviceCondition: { type: String, default: "", trim: true },
    deviceAccessories: { type: String, default: "", trim: true },
    // Sales and repairs: dollars off the lines' total, before tax. `income` is
    // already after it, so the lines add up to income + discount.
    discount: { type: Number, default: 0 },
    income: { type: Number, required: true, default: 0 },
    expense: { type: Number, required: true, default: 0 },
    salesTax: { type: Number, required: true, default: 0 },
    // The rate the record was taxed at (before any exemption), so editing it
    // later keeps its own rate even after the account's rate changes.
    taxRate: { type: Number, default: null },
    netProfit: { type: Number, required: true, default: 0 },
    customerName: { type: String, default: "", trim: true },
    customerPhone: { type: String, default: "", trim: true },
    customerInstagram: { type: String, default: "", trim: true },
    customerEmail: { type: String, default: "", trim: true },
    customerAddress: { type: String, default: "", trim: true },
    customerReference: { type: String, default: "", trim: true },
    customerOptionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // Where the job was, broken out of customerAddress so jobs can be counted by
    // area. Filled from the address lookup when there is one, otherwise from
    // what the address text itself says. Blank on records with no address.
    addressZip: { type: String, default: "", trim: true },
    addressCity: { type: String, default: "", trim: true },
    addressState: { type: String, default: "", trim: true },
    addressNeighborhood: { type: String, default: "", trim: true },
    addressLat: { type: Number, default: null },
    addressLng: { type: Number, default: null },
    // B2B: this record was sold to (or refunded to) a saved business rather than
    // a walk-in customer. businessOptionId points at that business; businessName
    // is a snapshot so the record still names it after the business is deleted.
    // The business also fills the customer* fields above, so every screen that
    // shows "who paid" keeps working without knowing about B2B.
    isB2B: { type: Boolean, default: false },
    businessOptionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    businessName: { type: String, default: "", trim: true },
    // B2B only: the business's own work order number for this job, from their
    // system, so they can match our invoice to their repair. Printed on the
    // invoice next to our invoice number. Not unique: it is theirs, not ours.
    workOrderNumber: { type: String, default: "", trim: true },
    // No sales tax is charged on this record (resale or exemption certificate).
    // Only ever true on a B2B record.
    taxExempt: { type: Boolean, default: false },
    // B2B payment terms in days, copied from the business when the record is
    // made B2B so later changes to the business do not move old due dates.
    // dueDate is always date + paymentTermsDays (null when there are no terms);
    // it is stored so "what is overdue" is a plain indexed-style query.
    paymentTermsDays: { type: Number, default: 0 },
    dueDate: { type: Date, default: null },
    // Set once the overdue push for this record has gone out.
    overdueNotified: { type: Boolean, default: false },
    productServiceName: { type: String, default: "", trim: true },
    productServiceType: {
      type: String,
      enum: ["", "product", "service"],
      default: ""
    },
    productServicePrice: { type: Number, required: true, default: 0 },
    productServiceOptionId: { type: mongoose.Schema.Types.ObjectId, default: null },
    inventoryUsage: [
      {
        itemId: { type: mongoose.Schema.Types.ObjectId, ref: "InventoryItem", required: true },
        name: { type: String, default: "", trim: true },
        sku: { type: String, default: "", trim: true },
        quantity: { type: Number, required: true },
        costPerUnit: { type: Number, required: true, default: 0 },
        totalCost: { type: Number, required: true, default: 0 }
      }
    ],
    inventoryCost: { type: Number, required: true, default: 0 },
    // Internal only. invoiceNote is the one printed for the customer.
    notes: { type: String, default: "", trim: true },
    invoiceNote: { type: String, default: "", trim: true },
    category: { type: String, default: "", trim: true },
    // Warranty callback: this record is rework on a previous job. callbackOf
    // points at the original entry so failure rates and time-to-failure can be
    // computed; it may be null for callbacks whose original job predates the app.
    isWarrantyCallback: { type: Boolean, default: false },
    callbackOf: { type: mongoose.Schema.Types.ObjectId, ref: "Entry", default: null },
    callbackReason: { type: String, default: "", trim: true },
    // Refund: this record hands money back for an earlier sale or repair.
    // refundOf points at that original so the original can show it was refunded
    // and the tax reversal can use the rate the original actually charged. Null
    // on every non-Refund record, and on refunds of work that predates the app.
    refundOf: { type: mongoose.Schema.Types.ObjectId, ref: "Entry", default: null },
    // Short code the customer is given so they can quote it when they call
    // about a warranty. Assigned on eligible records only, so it is empty on
    // expense lines and on every record that predates this feature.
    warrantyNumber: { type: String, default: "", trim: true, uppercase: true },
    // Warranty clock. Set when the job is completed, not when it is booked, so
    // a record that sits Pending on the bench for a week does not burn warranty.
    warrantyStartsAt: { type: Date, default: null },
    warrantyEndsAt: { type: Date, default: null },
    // Per-record kill switch for the warranty text, ticked on the record form.
    // Some jobs should not generate a customer text — a friend's console, a
    // redo where asking for a review would be tone deaf, a number that belongs
    // to a shop rather than a customer.
    //
    // Stored on the record rather than being a decision made at save time
    // because the text fires when the job first reaches Completed/Paid, which
    // is often a later save than the one where the box was ticked.
    // How this record was (or will be) paid. Must be set once the record is Paid.
    paymentMethod: { type: String, default: "", trim: true },
    payments: [
      {
        amount: { type: Number, required: true },
        date: { type: Date, required: true },
        method: { type: String, default: "", trim: true },
        note: { type: String, default: "", trim: true },
        createdAt: { type: Date, default: Date.now }
      }
    ],
    status: {
      type: String,
      required: true,
      enum: ["Pending", "Completed", "Paid"],
      default: "Pending"
    },
    // A photo of the paper receipt, for expenses. The image lives in the private
    // receipts bucket; this is only where to find it.
    receipt: {
      type: new mongoose.Schema(
        {
          path: { type: String, required: true },
          contentType: { type: String, default: "image/jpeg" },
          size: { type: Number, default: 0 },
          uploadedAt: { type: Date, default: Date.now }
        },
        { _id: false }
      ),
      default: undefined
    },
    // When the job is booked for, on its date: "HH:MM" in the business's own
    // time (America/Chicago), and how long it should take. Empty on records
    // with no appointment. A job with a time is laid out on the day's schedule
    // and holds its place in the Slot Finder.
    scheduledTime: { type: String, default: "", trim: true },
    scheduledMinutes: { type: Number, default: null },
    // Where the work stands: Booked, In progress, Ready, Done. Absent on records
    // saved before it existed; those read as In progress when Pending, else Done.
    jobStatus: { type: String, enum: ["Booked", "In progress", "Ready", "Done"] }
  },
  { timestamps: true }
);

entrySchema.set("optimisticConcurrency", true);

// accountId leads every index: all reads are scoped to one account, so it must
// be the first key for these to be usable.
entrySchema.index({ accountId: 1, date: -1, createdAt: -1 });
entrySchema.index({ accountId: 1, type: 1, status: 1, date: -1 });
entrySchema.index({ accountId: 1, customerOptionId: 1, type: 1, date: -1 });
entrySchema.index({ accountId: 1, isWarrantyCallback: 1, date: -1 });
// Every listed entry asks "was this refunded?", which is a lookup by the refund's
// refundOf pointer. Sparse: only refunds carry a non-null value.
entrySchema.index({ accountId: 1, refundOf: 1 }, { sparse: true });
// Warranty codes are quoted back by customers, so lookup must be indexed — and
// unique per account, since two live records sharing a code would make "which
// job is this?" unanswerable. Partial so the empty default doesn't collide
// across every legacy record.
entrySchema.index(
  { accountId: 1, warrantyNumber: 1 },
  { unique: true, partialFilterExpression: { warrantyNumber: { $gt: "" } } }
);

// Invoice numbers are quoted by customers, so each is unique within an account.
entrySchema.index(
  { accountId: 1, invoiceNumber: 1 },
  { unique: true, partialFilterExpression: { invoiceNumber: { $gt: "" } } }
);
// A console's serial number finds its repair history.
entrySchema.index({ accountId: 1, deviceSerial: 1 }, { partialFilterExpression: { deviceSerial: { $gt: "" } } });

tenantGuard(entrySchema, { modelName: "Entry" });

export const Entry = mongoose.model("Entry", entrySchema);
