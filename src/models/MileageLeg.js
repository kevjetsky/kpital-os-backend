import mongoose from "mongoose";
import { tenantGuard } from "./tenantGuard.js";

// The driving distance between two points, measured once with Google Routes
// and kept, so the mileage log never asks for the same leg twice. Points are
// coordinates rounded to 4 decimals (about 10 m); no address is stored.
const mileageLegSchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    key: { type: String, required: true },
    metres: { type: Number, default: null },
    // Google could not find a drive between the two points.
    unreachable: { type: Boolean, default: false }
  },
  { timestamps: true }
);

mileageLegSchema.index({ accountId: 1, key: 1 }, { unique: true });

tenantGuard(mileageLegSchema, { modelName: "MileageLeg" });

export const MileageLeg = mongoose.model("MileageLeg", mileageLegSchema);
