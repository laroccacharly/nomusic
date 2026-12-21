import { Context, Layer } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { NomusicApi } from "./api.ts"

export class NomusicClient extends Context.Service<NomusicClient, HttpApiClient.ForApi<typeof NomusicApi>>()(
  "nomusic/shared/client/NomusicClient",
) {
  static readonly make = (baseUrl: string) =>
    HttpApiClient.make(NomusicApi, {
      transformClient: HttpClient.mapRequest(HttpClientRequest.prependUrl(baseUrl)),
    })

  static readonly layer = (baseUrl: string) => Layer.effect(NomusicClient, NomusicClient.make(baseUrl))
}
