import { Console, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import * as Portless from "effect-lib/portless"
import { NomusicApi } from "#shared/api"
import { SERVICE_NAME } from "#shared/constants"
import { Nomusic } from "./service.ts"

const handlers = HttpApiBuilder.group(NomusicApi, "nomusic", (handlers) =>
  handlers
    .handle("state", () => Nomusic.use((service) => service.state))
    .handle("set", ({ payload }) => Nomusic.use((service) => service.set(payload))),
)

const routes = HttpApiBuilder.layer(NomusicApi).pipe(Layer.provide(handlers))

const logUrl = Layer.effectDiscard(
  Portless.LocalServer.use((server) => Console.error(`nomusic: listening on ${server.url}`)),
)

export const serverLayer = logUrl.pipe(
  Layer.provideMerge(
    Portless.serveApp(SERVICE_NAME, routes, {
      disableLogger: true,
      disableListenLog: true,
    }),
  ),
)
