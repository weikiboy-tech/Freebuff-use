import { LinuxDesktop } from "./linux.mjs";
import { MacDesktop } from "./macos.mjs";
import { WindowsDesktop } from "./windows.mjs";

/** Pick the input driver for this machine. */
export function createDesktop(options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform === "linux") return new LinuxDesktop(options);
  if (platform === "darwin") return new MacDesktop(options);
  if (platform === "win32") return new WindowsDesktop(options);
  throw new Error(`unsupported platform: ${platform}`);
}

export { LinuxDesktop, MacDesktop, WindowsDesktop };
