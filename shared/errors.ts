import { Schema } from "effect"

export class NomusicError extends Schema.TaggedError<NomusicError, { readonly brand: unique symbol }>()(
  "NomusicError",
  {
    message: Schema.String,
  },
) {}

export class BackendUnavailableError extends Schema.TaggedError<
  BackendUnavailableError,
  { readonly brand: unique symbol }
>()("BackendUnavailableError", {
  message: Schema.String,
}) {}

export class RecordingActiveError extends Schema.TaggedError<RecordingActiveError, { readonly brand: unique symbol }>()(
  "RecordingActiveError",
  {
    message: Schema.String,
  },
) {}

export class ServerUnavailableError extends Schema.TaggedError<
  ServerUnavailableError,
  { readonly brand: unique symbol }
>()("ServerUnavailableError", {
  message: Schema.String,
}) {}
