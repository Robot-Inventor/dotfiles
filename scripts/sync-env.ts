import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";

const NAME = "DO_NOT_TRACK";
const VALUE = "1";
const run = (command: string, args: string[], input?: string): void => {
    if (typeof input === "string") {
        execFileSync(command, args, { input, stdio: ["pipe", "inherit", "inherit"] });
    } else {
        execFileSync(command, args, { stdio: "inherit" });
    }
};

const runQuiet = (command: string, args: string[]): void => {
    execFileSync(command, args, { stdio: "ignore" });
};

const tryRun = (command: string, args: string[]): void => {
    try {
        runQuiet(command, args);
    } catch {
        // The job is expected to be absent after this command has run once.
    }
};

switch (process.platform) {
    case "win32": {
        const wslEnv = (process.env["WSLENV"] ?? "").split(":").filter(Boolean);
        if (!wslEnv.some((entry) => entry.split("/")[0] === NAME)) {
            runQuiet("setx", ["WSLENV", [...wslEnv, NAME].join(":")]);
        }

        runQuiet("setx", [NAME, VALUE]);
        const userProfile = process.env["USERPROFILE"];
        if (userProfile) {
            runQuiet("setx", ["HOME", userProfile]);
        }

        break;
    }
    case "linux": {
        const path = "/etc/environment";
        const content = existsSync(path) ? readFileSync(path, "utf8") : "";
        if (new RegExp(`^${NAME}=`, "mu").test(content)) break;

        const separator = content && !content.endsWith("\n") ? "\n" : "";
        run("sudo", ["tee", "-a", path], `${separator}${NAME}=${VALUE}\n`);
        break;
    }
    case "darwin": {
        run("launchctl", ["setenv", NAME, VALUE]);
        const uid = process.getuid?.();
        const plistPath = `${homedir()}/Library/LaunchAgents/local.donottrack.plist`;
        const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>local.donottrack</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/launchctl</string>
    <string>setenv</string>
    <string>${NAME}</string>
    <string>${VALUE}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`;

        if (!existsSync(plistPath) || readFileSync(plistPath, "utf8") !== plist) {
            mkdirSync(dirname(plistPath), { recursive: true });
            writeFileSync(plistPath, plist);
            tryRun("launchctl", ["bootout", `gui/${String(uid)}`, plistPath]);
            tryRun("launchctl", ["bootstrap", `gui/${String(uid)}`, plistPath]);
        }

        break;
    }
    case "aix":
    case "android":
    case "cygwin":
    case "freebsd":
    case "haiku":
    case "netbsd":
    case "openbsd":
    case "sunos":
    default:
        throw new Error(`Unsupported platform: ${process.platform}`);
}
