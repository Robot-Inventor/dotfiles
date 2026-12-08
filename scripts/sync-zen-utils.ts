import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync, lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

interface ModEntry {
    id: string;
    homepage?: string;
}

interface GitHubRepo {
    author: string;
    name: string;
    ref: string;
    folder: string;
}

const repoZenDir = join(import.meta.dir, "..", "dotfiles", "zen");
const modsJsonSource = join(repoZenDir, "mods.json");
const userJsSource = join(repoZenDir, "user.js");
const parseGitHubUrl = (homepage: string): GitHubRepo => {
    const stripped = homepage
        .trim()
        .replace(/^https?:\/\//u, "")
        .replace(/\/+$/u, "");

    const match =
        /^(?:github\.com\/)?(?<author>[\w.-]+)\/(?<name>[\w.-]+)(?:\/(?:tree|commit)\/(?<ref>[\w.-]+)(?:\/(?<folder>.*))?)?$/u.exec(
            stripped
        );

    if (!match?.groups) {
        throw new Error(`Unsupported GitHub mod location: "${homepage}"`);
    }

    const { author, folder = "", name, ref = "" } = match.groups;
    if (!author || !name) {
        throw new Error(`Unsupported GitHub mod location: "${homepage}"`);
    }

    return {
        author,
        folder,
        name,
        ref
    };
};

const revisionFor = async (repo: GitHubRepo): Promise<string> => {
    if (repo.ref) return repo.ref;

    const response = await fetch(`https://api.github.com/repos/${repo.author}/${repo.name}`);
    if (!response.ok) {
        throw new Error(
            `Failed to resolve the default branch of ${repo.author}/${repo.name}: ${String(response.status)}`
        );
    }

    return ((await response.json()) as { default_branch: string }).default_branch;
};

const extractSnapshot = (workDir: string, id: string): void => {
    const untar =
        process.platform === "win32" ? join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe") : "tar";

    const extraction = spawnSync(untar, ["-xf", join(workDir, "snapshot.zip"), "-C", workDir], {
        stdio: "ignore"
    });

    if (extraction.error || extraction.status) {
        throw new Error(`Failed to extract the mod archive of ${id}.`);
    }
};

const downloadRepoSnapshot = async (repo: GitHubRepo, id: string): Promise<string> => {
    const revision = await revisionFor(repo);
    const archiveRef = /^[0-9a-f]{40}$/iu.test(revision) ? revision : `refs/heads/${revision}`;
    const response = await fetch(`https://codeload.github.com/${repo.author}/${repo.name}/zip/${archiveRef}`);
    if (!response.ok) {
        throw new Error(`Failed to download ${repo.author}/${repo.name} (${revision}): ${String(response.status)}`);
    }

    const workDir = await mkdtemp(join(tmpdir(), "sine-"));
    writeFileSync(join(workDir, "snapshot.zip"), Buffer.from(await response.arrayBuffer()));
    extractSnapshot(workDir, id);

    return workDir;
};

const joinFolder = (entries: string[], workDir: string, folder: string): string => {
    const firstDirectory = entries.map((name) => join(workDir, name)).find((path) => lstatSync(path).isDirectory());

    if (!firstDirectory) {
        throw new Error("the archive does not contain a repository directory.");
    }

    return folder === "" ? firstDirectory : join(firstDirectory, ...folder.split("/"));
};

const installMod = async (modsDir: string, id: string, entry: ModEntry): Promise<boolean> => {
    const modDir = join(modsDir, id);
    if (existsSync(modDir)) {
        process.stdout.write(`    ${id}: already installed, skipping.\n`);

        return false;
    }

    if (!entry.homepage) {
        process.stderr.write(`    ${id}: no homepage in mods.json, cannot install.\n`);

        return true;
    }

    try {
        const repo = parseGitHubUrl(entry.homepage);
        const workDir = await downloadRepoSnapshot(repo, id);
        const contentRoot = joinFolder(await readdir(workDir), workDir, repo.folder);
        if (!existsSync(contentRoot)) {
            throw new Error(`the archive does not contain the "${repo.folder}" folder.`);
        }

        await cp(contentRoot, modDir, { recursive: true });
        await rm(workDir, { force: true, recursive: true });
        process.stdout.write(`    ${id}: installed from ${repo.author}/${repo.name}.\n`);

        return false;
    } catch (error) {
        await rm(modDir, { force: true, recursive: true });
        process.stderr.write(`    ${id}: ${error instanceof Error ? error.message : String(error)}\n`);

        return true;
    }
};

const installMods = async (profileDir: string): Promise<boolean> => {
    const mods = JSON.parse(await readFile(modsJsonSource, "utf8")) as Record<string, ModEntry>;
    const modsDir = join(profileDir, "chrome", "sine-mods");
    await mkdir(modsDir, { recursive: true });
    const failures = await Object.entries(mods).reduce<Promise<boolean[]>>(async (previous, [id, entry]) => {
        const results = await previous;
        results.push(await installMod(modsDir, id, entry));

        return results;
    }, Promise.resolve([]));

    return failures.some(Boolean);
};

const exportPrefs = async (profileDir: string): Promise<void> => {
    const prefsJs = await readFile(join(profileDir, "prefs.js"), "utf8");
    const ids = Object.keys(JSON.parse(await readFile(modsJsonSource, "utf8")) as Record<string, ModEntry>);
    const prefixes = ["mod.", "sine.", "uc.", ...ids.map((id) => `${id}.`)] as const;
    const excludedPrefs = new Set(["sine.engine.pending-restart", "zia.siteColors"]);
    const prefName = (line: string): string | null => {
        const match = /^user_pref\("(?<name>[^"]+)"/u.exec(line);

        return match?.groups ? (match.groups["name"] ?? null) : null;
    };

    const lines = prefsJs
        .split(/\r?\n/u)
        .filter((line) => {
            const name = prefName(line);

            return name !== null && prefixes.some((prefix) => name.startsWith(prefix)) && !excludedPrefs.has(name);
        })
        .sort();

    const content = [
        "// Generated by dotfiles scripts/sync-zen.ts export. Do not edit directly.",
        '// Applies Sine ("sine.*") and Sine mod ("mod.*", "uc.*", "<mod id>.*") preferences on browser startup.',
        ...(lines.length ? [] : [""]),
        ...lines,
        ""
    ].join("\n");

    await writeFile(userJsSource, content, "utf8");
};

export { exportPrefs, installMods, modsJsonSource, userJsSource };
