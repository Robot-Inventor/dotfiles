import { dirname, isAbsolute, join, resolve } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { exportPrefs, installMods, modsJsonSource, userJsSource } from "./sync-zen-utils.js";
import { mkdir, readFile, rm, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";

type Ini = Record<string, Record<string, string>>;
const SINGLE_PROFILE_COUNT = 1;
const EXIT_SUCCESS = 0;
const parseIni = (text: string): Ini => {
    const ini: Ini = {};
    let section = "";
    for (const rawLine of text.split(/\r?\n/u)) {
        const line = rawLine.trim();
        const header = /^\[(?<name>.+)\]$/u.exec(line);
        const pair = /^(?<key>[^=]+)=(?<value>.*)$/u.exec(line);
        const name = header?.groups?.["name"];
        const key = pair?.groups?.["key"];
        const value = pair?.groups?.["value"];
        if (name) {
            section = name;
            ini[section] ??= {};
        } else if (section) {
            const values = ini[section];
            if (values) {
                if (key && typeof value === "string") {
                    values[key] = value;
                }
            }
        }
    }

    return ini;
};

const readIni = async (path: string): Promise<Ini> => parseIni(await readFile(path, "utf8"));
const defaultProfileDir = async (): Promise<string | null> => {
    const home = homedir();
    const roots: Record<string, string> = {
        darwin: join(home, "Library", "Application Support", "zen"),
        win32: join(process.env["APPDATA"] ?? join(home, "AppData", "Roaming"), "zen")
    };

    const root = roots[process.platform] ?? join(home, ".zen");
    if (!existsSync(root)) {
        return null;
    }

    let profilePath = "";
    const installsIni = join(root, "installs.ini");
    if (existsSync(installsIni)) {
        const defaults = new Set(Object.values(await readIni(installsIni)).map((section) => section["Default"]));
        const defaultProfile = defaults.values().next().value;
        if (defaults.size === SINGLE_PROFILE_COUNT && typeof defaultProfile === "string") {
            profilePath = defaultProfile;
        }
    }

    if (!profilePath) {
        const profilesIni = join(root, "profiles.ini");
        if (existsSync(profilesIni)) {
            profilePath =
                Object.values(await readIni(profilesIni)).find((section) => section["Default"] === "1")?.["Path"] ?? "";
        }
    }

    if (!profilePath) {
        throw new Error(`Failed to resolve the default Zen profile from installs.ini/profiles.ini in ${root}.`);
    }

    return isAbsolute(profilePath) ? profilePath : join(root, profilePath);
};

const linkFile = async (source: string, target: string): Promise<void> => {
    await mkdir(dirname(target), { recursive: true });
    await rm(target, { force: true, recursive: true });
    try {
        await symlink(source, target, "file");
    } catch (error) {
        if (process.platform !== "win32") {
            throw error;
        }

        const mklink = spawnSync(
            process.env["ComSpec"] ?? "cmd.exe",
            ["/d", "/s", "/c", `mklink "${target}" "${source}"`],
            { stdio: "ignore", windowsVerbatimArguments: true }
        );

        if (mklink.status !== EXIT_SUCCESS) {
            throw error;
        }
    }
};

const isLinkedTo = (source: string, target: string): boolean => {
    try {
        return realpathSync(target) === realpathSync(source);
    } catch {
        return false;
    }
};

const wireProfileLinks = async (profileDir: string): Promise<void> => {
    const links: Array<{ source: string; target: string }> = [
        {
            source: modsJsonSource,
            target: join(profileDir, "chrome", "sine-mods", "mods.json")
        }
    ];

    if (existsSync(userJsSource)) {
        links.push({ source: userJsSource, target: join(profileDir, "user.js") });
    } else {
        process.stderr.write(`    user.js is missing in dotfiles; run "sync-zen export" once.\n`);
    }

    const pendingLinks = links.filter(({ source, target }) => !isLinkedTo(source, target));
    await pendingLinks.reduce<Promise<void>>(async (previous, { source, target }) => {
        await previous;
        await linkFile(resolve(source), target);
        process.stdout.write(`    linked ${target} -> ${source}\n`);
    }, Promise.resolve());
};

const main = async (): Promise<void> => {
    const mode = process.argv[2] ?? "apply";
    if (mode !== "apply" && mode !== "export") {
        throw new Error(`Unknown mode "${mode}". Use "export" or pass no arguments.`);
    }

    const profileDir = await defaultProfileDir();
    if (!profileDir) {
        process.stdout.write("    Zen profile directory not found; skipping.\n");

        return;
    }

    if (mode === "export") {
        await exportPrefs(profileDir);
        process.stdout.write(`Exported mod preferences to ${userJsSource}.\n`);
        process.stdout.write("Review the diff and commit it manually.\n");

        return;
    }

    const sineMarker = join(profileDir, "chrome", "JS", "sine.sys.mjs");
    if (!existsSync(sineMarker)) {
        throw new Error(
            `Sine is not installed in the profile (${profileDir}). Install Sine with its official installer first, see https://github.com/sineorg/docs. This script never installs Sine itself.`
        );
    }

    await wireProfileLinks(profileDir);
    const hasFailures = await installMods(profileDir);

    if (hasFailures) {
        throw new Error("One or more mods failed to install; see the errors above.");
    }

    process.stdout.write("Sine sync complete. Restart Zen to load newly installed mods.\n");
};

await main();
