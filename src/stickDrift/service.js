// Stick Drift work order workflow. The routes (and through them the MCP tools) all call into here.
// Nothing in this module touches entries, inventory, tax or reports: "Log record" (record.js) does,
// when the owner taps it.
//
// The workflow lives in ./workOrders, one file per side of it:
//   website.js      the customer: place an order, manage its label by token
//   owner.js        the owner: find, list, label, move and delete work orders
//   returnLabel.js  the label back to the customer
//   inboundLabel.js the prepaid label in, labelView.js what the label page shows
export {
  createWorkOrder,
  inboundLabelPdfByToken,
  inboundLabelPdfByTicket,
  retryInboundLabelByToken,
  selfShipByToken,
} from "./workOrders/website.js";
export { hasWorkingLabel } from "./workOrders/inboundLabel.js";
export { labelView } from "./workOrders/labelView.js";
export { getWorkOrder, getWorkOrderByToken } from "./workOrders/shared.js";
export {
  addNote,
  changeStatus,
  deleteWorkOrder,
  listWorkOrders,
  ownerInboundLabelPdf,
  ownerMakeInboundLabel,
  setReturnTracking,
} from "./workOrders/owner.js";
export { ownerBuyReturnLabel, ownerQuoteReturnLabel, ownerReturnLabelPdf } from "./workOrders/returnLabel.js";
