import { describe, expect, it } from "vitest";
import { NullError } from "../../../src/lib/guards/index.js";

describe("NullError", () => {
  it("is a plain Error subclass", () => {
    const error = new NullError("value was unexpectedly null");
    expect(error).toBeInstanceOf(NullError);
    expect(error).toBeInstanceOf(Error);
  });

  it("carries the provided message on Error#message", () => {
    const error = new NullError("value was unexpectedly null");
    expect(error.message).toBe("value was unexpectedly null");
  });

  it("sets its own error name for logging/debugging", () => {
    const error = new NullError("boom");
    expect(error.name).toBe("NullError");
  });
});
