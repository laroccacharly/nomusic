import { homedir } from "node:os"
import { Config, Context, Effect, Layer, Path, String } from "effect"

const envOr = (name: string, fallback: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((value) => {
      if (value === "") return fallback
      return value
    }),
  )

const expandHome = (home: string) => String.replace(/^~(?=\/|$)/u, home)

export interface PathsShape {
  readonly join: Path.Path["join"]
  readonly resolve: Path.Path["resolve"]
  readonly dirname: Path.Path["dirname"]
  readonly basename: Path.Path["basename"]
  readonly nomusicHome: string
  readonly cacheDir: string
  readonly modelCacheDir: string
  readonly runtimeDir: string
  readonly statePath: string
  readonly deepFilterPlugin: string
  readonly packageDir: string
  readonly pythonDir: string
  readonly cliPath: string
  readonly pluginDir: string
}

export class Paths extends Context.Service<Paths, PathsShape>()("nomusic/paths") {
  static readonly layer: Layer.Layer<Paths, never, Path.Path> = Layer.effect(
    Paths,
    Effect.gen(function* () {
      const path = yield* Path.Path
      const home = homedir()
      const rawHome = yield* envOr("NOMUSIC_HOME", path.join(home, ".nomusic"))
      const nomusicHome = path.resolve(expandHome(home)(rawHome))
      const cacheDir = path.join(nomusicHome, "cache")
      const modelCacheDir = path.join(cacheDir, "models")
      const runtimeDir = path.join(nomusicHome, "run")
      const packageDir = path.join(import.meta.dir, "..")

      return Paths.of({
        join: path.join,
        resolve: path.resolve,
        dirname: path.dirname,
        basename: path.basename,
        nomusicHome,
        cacheDir,
        modelCacheDir,
        runtimeDir,
        statePath: path.join(runtimeDir, "state.json"),
        deepFilterPlugin: "/usr/lib/ladspa/libdeep_filter_ladspa.so",
        packageDir,
        pythonDir: path.join(packageDir, "python"),
        cliPath: path.join(packageDir, "src", "cli.ts"),
        pluginDir: path.join(packageDir, "plugin"),
      })
    }).pipe(Effect.orDie),
  )
}
