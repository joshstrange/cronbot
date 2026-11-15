export interface ServiceOptions {
  nodePath: string;
  cliPath: string;
  stateDir: string;
  /** Environment embedded in the service definitions. Must never carry secrets. */
  env: Record<string, string>;
}

export interface ServiceFile {
  path: string;
  contents: string;
}

export interface NotifyOptions {
  title: string;
  message: string;
  /** argv that focuses the run's terminal when the notification is clicked. */
  focusArgv?: string[];
  /** Notifications with the same group replace each other. */
  group?: string;
}

export interface Platform {
  serviceFiles(o: ServiceOptions): ServiceFile[];
  installCommands(files: ServiceFile[]): string[][];
  uninstallCommands(): string[][];
  /** Service definition files written by the piece-1 serve and tick services. */
  legacyServicePaths(): string[];
  /** Stops and disables the piece-1 services. Failures are expected when they are absent. */
  legacyUninstallCommands(): string[][];
  /** True when the daemon service is loaded (darwin) or active (linux). */
  serviceLoaded(): Promise<boolean>;
  /** Shown by the CLI when the server is down. */
  restartHint(): string;
  /** Best effort; rejects only when no delivery mechanism worked. */
  notify(o: NotifyOptions): Promise<void>;
}

/** Process and filesystem seams, replaced in tests. */
export interface PlatformDeps {
  execFile(file: string, args: string[]): Promise<void>;
  exists(path: string): boolean;
  homeDir(): string;
  uid(): number;
}
