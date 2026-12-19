import { describe, expect, it } from "vitest";
import { InvalidShapeError } from "../../../src/lib/guards/index.js";

describe("InvalidShapeError", () => {
  it("is a plain Error subclass", () => {
    const error = new InvalidShapeError("value did not have the expected shape");
    expect(error).toBeInstanceOf(InvalidShapeError);
    expect(error).toBeInstanceOf(Error);
  });

  it("carries the provided message on Error#message", () => {
    const error = new InvalidShapeError("value did not have the expected shape");
    expect(error.message).toBe("value did not have the expected shape");
  });

  it("sets its own error name for logging/debugging", () => {
    const error = new InvalidShapeError("boom");
    expect(error.name).toBe("InvalidShapeError");
  });
});
