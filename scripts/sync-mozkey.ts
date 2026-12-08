import {
    backupPath,
    canonicalRoundTripMatches,
    canonicalizeTopLevelFields,
    changedFieldNumbers,
    configJsonPath,
    decodeLiveConfig,
    fail,
    isProcessRunning,
    isWindows,
    loadConfigType,
    mergeSettings,
    protoPath,
    readSettings,
    stopServer,
    targetDir,
    targetPath,
    toObjectOptions,
    toolProcess
} from "./sync-mozkey-config.js";
import { existsSync, readFileSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { updateProto, validateSettings, validateSettingsObject } from "./sync-mozkey-utils.js";
import type { Type } from "protobufjs";

const ZERO = 0;
const JSON_INDENT = 4;
const replaceFile = async (path: string, content: Buffer | string, message: string): Promise<void> => {
    const temporaryPath = `${path}.tmp`;
    try {
        await writeFile(temporaryPath, content);
        await rename(temporaryPath, path);
    } catch (error) {
        await rm(temporaryPath, { force: true }).catch(() => null);
        fail(`${message}: ${error instanceof Error ? error.message : String(error)}`);
    }
};

const reportChanges = (Config: Type, live: Buffer, merged: Buffer): void => {
    const changed = changedFieldNumbers(live, merged);
    const names = changed.map((number) => Config.fieldsById[number]?.name ?? String(number));
    process.stdout.write(`mozkey: updated ${String(changed.length)} setting(s): ${names.join(", ")}\n`);
    const iconField = Config.fields["windowsImeIconStyle"];
    if (iconField && changed.includes(iconField.id)) {
        process.stdout.write(
            "mozkey: the IME icon style is stored in config1.db but applied through the MozKey settings dialog. Open it once on this machine to update the taskbar icon.\n"
        );
    }
};

const applyConfig = async (): Promise<void> => {
    if (!isWindows) {
        process.stdout.write("mozkey: skipping apply on this platform\n");

        return;
    }

    if (!existsSync(targetDir)) {
        fail(`${targetDir} does not exist. Install MozKey first.`);
    }

    const Config = await loadConfigType();
    const settings = readSettings();
    validateSettings(Config, settings);
    const live = existsSync(targetPath) ? readFileSync(targetPath) : Buffer.alloc(ZERO);
    const merged = mergeSettings(Config, decodeLiveConfig(Config, live), settings);
    if (Buffer.compare(merged, canonicalizeTopLevelFields(live)) === ZERO) {
        process.stdout.write("mozkey: config1.db is already up to date\n");

        return;
    }

    if (isProcessRunning(toolProcess)) {
        fail(`${toolProcess} is running. Close the MozKey settings dialog and try again.`);
    }

    stopServer();
    if (live.length > ZERO && !existsSync(backupPath)) {
        await replaceFile(backupPath, live, `failed to update ${backupPath}`);
    }

    await replaceFile(targetPath, merged, `failed to update ${targetPath}`);
    reportChanges(Config, live, merged);
};

const exportConfig = async (): Promise<void> => {
    if (!isWindows) {
        process.stdout.write("mozkey: skipping export on this platform\n");

        return;
    }

    if (!existsSync(targetDir)) {
        fail(`${targetDir} does not exist. Install MozKey first.`);
    }

    if (!existsSync(targetPath)) {
        fail(`${targetPath} does not exist. Open the MozKey settings once, then try again.`);
    }

    const Config = await loadConfigType();
    const live = readFileSync(targetPath);
    if (live.length === ZERO) {
        fail(`${targetPath} is empty. Open the MozKey settings once, then try again.`);
    }

    const object = Config.toObject(decodeLiveConfig(Config, live), toObjectOptions) as Record<string, unknown>;
    delete object["generalConfig"];
    const ordered = Object.fromEntries(
        Object.values(Config.fieldsById)
            .sort((left, right) => left.id - right.id)
            .filter((field) => field.name in object)
            .map((field) => [field.name, object[field.name]])
    );

    if (Object.keys(ordered).length === ZERO) {
        fail(`decoded no settings from ${targetPath}; refusing to overwrite ${configJsonPath}`);
    }

    validateSettingsObject(Config, ordered, "");
    await replaceFile(
        configJsonPath,
        `${JSON.stringify(ordered, null, JSON_INDENT)}\n`,
        `failed to write ${configJsonPath}`
    );

    process.stdout.write(`mozkey: exported ${String(Object.keys(ordered).length)} settings to ${configJsonPath}\n`);
};

const COMMAND_OFFSET = 2;
const main = async (): Promise<void> => {
    const [mode = "apply", ...args] = process.argv.slice(COMMAND_OFFSET);
    switch (mode) {
        case "apply":
            await applyConfig();
            break;
        case "export":
            await exportConfig();
            break;
        case "update-proto":
            await updateProto(args[0], protoPath);
            break;
        default:
            fail(`unknown mode: ${mode}`);
    }
};

if (import.meta.main) {
    await main();
}

export { canonicalRoundTripMatches, canonicalizeTopLevelFields, mergeSettings };
