#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Console, Effect, Layer } from "effect"
import { Command } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import pkg from "../package.json" with { type: "json" }
import { nomusicCommand } from "./commands.ts"
import { Paths } from "./paths.ts"

const report = (error: { readonly message: string }) =>
  Console.error(`nomusic: ${error.message}`).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = 1
      }),
    ),
  )

const platform = Layer.mergeAll(BunServices.layer, FetchHttpClient.layer)
const mainLayer = Paths.layer.pipe(Layer.provideMerge(platform))

BunRuntime.runMain(
  Command.run(nomusicCommand, { version: pkg.version }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the program's entry point
    Effect.provide(mainLayer),
    Effect.catchTags({
      BackendUnavailableError: report,
      NomusicError: report,
      RecordingActiveError: report,
      ServerUnavailableError: report,
      OmarchyPluginError: report,
      SystemdServiceError: report,
      RegistryError: report,
      UrlFileError: report,
    }),
  ),
)
