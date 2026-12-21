import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { BackendUnavailableError, NomusicError, RecordingActiveError } from "./errors.ts"
import { NomusicChange, NomusicState } from "./state.ts"

export class NomusicApi extends HttpApi.make("nomusic").add(
  HttpApiGroup.make("nomusic").add(
    HttpApiEndpoint.get("state", "/api/state", { success: NomusicState }),
    HttpApiEndpoint.put("set", "/api/state", {
      payload: NomusicChange,
      success: NomusicState,
      error: [
        BackendUnavailableError.pipe(HttpApiSchema.status(400)),
        RecordingActiveError.pipe(HttpApiSchema.status(409)),
        NomusicError.pipe(HttpApiSchema.status(500)),
      ],
    }),
  ),
) {}
