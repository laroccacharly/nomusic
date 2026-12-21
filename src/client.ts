import { Effect, type FileSystem } from "effect"
import type { HttpClient } from "effect/http"
import { discover } from "effect-lib/portless/client"
import { NomusicClient } from "#shared/client"
import { SERVER_NOT_RUNNING_MESSAGE, SERVER_URL_ENV, SERVICE_NAME } from "#shared/constants"
import { ServerUnavailableError } from "#shared/errors"

const unavailable = () => new ServerUnavailableError({ message: SERVER_NOT_RUNNING_MESSAGE })

export const serverClient: Effect.Effect<
  NomusicClient["Service"],
  ServerUnavailableError,
  FileSystem.FileSystem | HttpClient.HttpClient
> = discover(SERVICE_NAME, { overrideEnv: SERVER_URL_ENV }).pipe(
  Effect.mapError(unavailable),
  Effect.flatMap(NomusicClient.make),
)
