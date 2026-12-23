import { describe, expect, it } from "vitest";
import { detectMcu } from "../src/diagnostics/mcu";

describe("MCU detection", () => {
  it("classifies Intel as MCU2 and AMD as MCU3", () => {
    expect(detectMcu("Intel HD Graphics")).toBe("MCU2");
    expect(detectMcu("AMD Radeon Graphics")).toBe("MCU3");
    expect(detectMcu("")).toBe("unknown");
  });
});
