// Where a booking is in a few words, and the drive lines in the owner's emails.
import { describe, expect, it } from "vitest";
import { placeLabel } from "../slotFinder/dayBookings.js";
import { routeLines, routeText } from "../booking/notify/route.js";

describe("placeLabel", () => {
  it("is the city and ZIP, whatever else the location holds", () => {
    expect(placeLabel("810 Brooks Ave, Rosenberg, TX 77471")).toBe("Rosenberg 77471");
    expect(placeLabel("8510 Bartletts Harbor Ct, Houston, TX 77040, USA")).toBe("Houston 77040");
    expect(placeLabel("12 Elm St, Apt 4, Sugar Land, TX 77498-1234")).toBe("Sugar Land 77498");
    expect(placeLabel("12 Elm St, TX 77498")).toBe("77498");
    expect(placeLabel("1919 Quiet Gdn Ln")).toBe("");
    expect(placeLabel("")).toBe("");
  });
});

describe("routeLines", () => {
  it("reads from the job before and on to the job after, marking long drives", () => {
    const route = { fromJobAt: "3:00 PM", fromPlace: "Houston 77086", driveInMin: 47, toJobAt: "7:00 PM", toPlace: "", driveOutMin: 20, longMin: 45 };
    expect(routeLines(route)).toEqual([
      { label: "From your 3:00 PM job (Houston 77086)", minutes: 47, note: "", long: true },
      { label: "On to your 7:00 PM job", minutes: 20, note: "", long: false }
    ]);
    expect(routeText(route)).toEqual([
      "From your 3:00 PM job (Houston 77086): about 47 min (long drive)",
      "On to your 7:00 PM job: about 20 min"
    ]);
  });

  it("starts from home with a leave-by time and ends at home, and is empty without a route", () => {
    const route = { fromJobAt: null, driveInMin: 25, leaveHomeBy: "8:25 AM", toJobAt: null, driveOutMin: null, driveHomeMin: 30, homeAt: "10:30 AM", longMin: 45 };
    expect(routeText(route)).toEqual(["From home: about 25 min, leave by 8:25 AM", "Then home: about 30 min, home around 10:30 AM"]);
    expect(routeLines(null)).toEqual([]);
    expect(routeLines({})).toEqual([]);
  });
});
