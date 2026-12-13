import assert from "node:assert/strict"
import { Result } from "effect"

export function expectSuccess<A, E>(result: Result.Result<A, E>): A {
  assert.ok(Result.isSuccess(result), Result.isFailure(result) && String(result.failure) || undefined)
  return result.success
}

export function expectFailure<A, E>(result: Result.Result<A, E>, message?: RegExp | typeof RangeError) {
  assert.ok(Result.isFailure(result), "Expected validation to fail")
  if (message instanceof RegExp) assert.match(String(result.failure), message)
  else if (message) assert.ok(result.failure instanceof message)
  return result.failure
}
