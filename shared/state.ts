import { Schema } from "effect"

export const BackendDevice = Schema.Literals(["cpu", "gpu"])
export type BackendDevice = typeof BackendDevice.Type

export const BackendInfo = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.String,
  device: BackendDevice,
  description: Schema.String,
  reason: Schema.String,
})
export type BackendInfo = typeof BackendInfo.Type

export const NomusicState = Schema.Struct({
  on: Schema.Boolean,
  backend: Schema.NonEmptyString,
  backends: Schema.Array(BackendInfo),
  targetSink: Schema.String,
  error: Schema.String,
})
export type NomusicState = typeof NomusicState.Type

export const NomusicChange = Schema.Struct({
  on: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.Literal("toggle")])),
  backend: Schema.optionalKey(Schema.NonEmptyString),
})
export type NomusicChange = typeof NomusicChange.Type
