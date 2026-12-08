import { existsSync, readFileSync } from "node:fs";
import protobuf, { type Message, type Type } from "protobufjs";
import { fail } from "./sync-mozkey-utils.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = join(import.meta.dir, "..");
const mozkeyDir = join(repoRoot, "dotfiles", "mozkey");
const configJsonPath = join(mozkeyDir, "config.json");
const protoPath = join(mozkeyDir, "config.proto");
const targetDir = join(homedir(), "AppData", "LocalLow", "Mozc");
const targetPath = join(targetDir, "config1.db");
const backupPath = join(targetDir, "config1.db.bak");
const serverProcess = "mozc_server.exe";
const toolProcess = "mozc_tool.exe";
const isWindows = process.platform === "win32";
const WIRE_TYPE_MODULUS = 8;
const INVALID_FIELD_NUMBER = 0;
const BUFFER_EQUAL = 0;
const ZERO = 0;
interface TopLevelField {
    number: number;
    raw: Buffer;
}

const splitTopLevelFields = (buffer: Buffer): TopLevelField[] => {
    const reader = protobuf.Reader.create(buffer);
    const fields: TopLevelField[] = [];
    while (reader.pos < reader.len) {
        const start = reader.pos;
        const tag = reader.uint32();
        const number = Math.floor(tag / WIRE_TYPE_MODULUS);
        const wireType = tag % WIRE_TYPE_MODULUS;
        if (number === INVALID_FIELD_NUMBER) {
            throw new Error("invalid field number 0");
        }

        reader.skipType(wireType);
        fields.push({ number, raw: buffer.subarray(start, reader.pos) });
    }

    return fields;
};

const groupByNumber = (buffer: Buffer): Map<number, Buffer[]> => {
    const grouped = new Map<number, Buffer[]>();
    for (const field of splitTopLevelFields(buffer)) {
        const raws = grouped.get(field.number) ?? [];
        raws.push(field.raw);
        grouped.set(field.number, raws);
    }

    return grouped;
};

const canonicalizeTopLevelFields = (buffer: Buffer): Buffer =>
    Buffer.concat(
        splitTopLevelFields(buffer)
            .sort((left, right) => left.number - right.number)
            .map((field) => field.raw)
    );

const changedFieldNumbers = (live: Buffer, merged: Buffer): number[] => {
    const before = groupByNumber(live);
    const after = groupByNumber(merged);
    const changed: number[] = [];
    for (const number of new Set([...before.keys(), ...after.keys()])) {
        const previous = before.get(number);
        const next = after.get(number);
        if (!previous || !next) {
            changed.push(number);
        } else {
            const lengthsDiffer = previous.length !== next.length;
            const valuesDiffer = previous.some(
                (raw, index) => !next[index] || Buffer.compare(raw, next[index]) !== BUFFER_EQUAL
            );

            if (lengthsDiffer || valuesDiffer) {
                changed.push(number);
            }
        }
    }

    return changed.sort((left, right) => left - right);
};

const loadConfigType = async (): Promise<Type> => {
    if (!existsSync(protoPath)) {
        fail(`${protoPath} does not exist. Run "mise run mozkey-update-proto" first.`);
    }

    try {
        const root = await protobuf.load(protoPath);

        return root.lookupType("mozc.config.Config");
    } catch (error) {
        return fail(`failed to load ${protoPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
};

const toObjectOptions = {
    arrays: false,
    bytes: String,
    defaults: false,
    enums: String,
    longs: String,
    objects: false
} as const;

const canonicalRoundTripMatches = (Config: Type, live: Buffer, message: Message): boolean => {
    const object = Config.toObject(message, toObjectOptions);
    const reencoded = Buffer.from(Config.encode(Config.fromObject(object)).finish());

    return Buffer.compare(canonicalizeTopLevelFields(reencoded), canonicalizeTopLevelFields(live)) === BUFFER_EQUAL;
};

const unknownTopLevelFields = (Config: Type, live: Buffer): number[] => {
    const known = new Set(Object.values(Config.fieldsById).map((field) => field.id));

    return [...new Set(splitTopLevelFields(live).map((field) => field.number))].filter((number) => !known.has(number));
};

const decodeMessage = (Config: Type, live: Buffer): Message => {
    try {
        return Config.decode(live);
    } catch (error) {
        return fail(`failed to decode config1.db: ${error instanceof Error ? error.message : String(error)}`);
    }
};

const inspectLiveConfig = (Config: Type, live: Buffer, message: Message): { matches: boolean; unknown: number[] } => {
    try {
        const matches = canonicalRoundTripMatches(Config, live, message);
        const unknown = unknownTopLevelFields(Config, live);

        return {
            matches,
            unknown
        };
    } catch (error) {
        return fail(`failed to read config1.db: ${error instanceof Error ? error.message : String(error)}`);
    }
};

const decodeLiveConfig = (Config: Type, live: Buffer): Message => {
    const message = decodeMessage(Config, live);
    const { matches, unknown } = inspectLiveConfig(Config, live, message);
    if (!matches) {
        const detail = unknown.length > ZERO ? ` (${unknown.join(", ")})` : "";
        fail(
            `the live config1.db contains settings or values the vendored proto does not know${detail}. Run "mise run mozkey-update-proto" and try again.`
        );
    }

    return message;
};

const mergeSettings = (Config: Type, message: Message, settings: Record<string, unknown>): Buffer => {
    try {
        const live = Config.toObject(message, toObjectOptions) as Record<string, unknown>;
        const encoded = Buffer.from(Config.encode(Config.fromObject({ ...live, ...settings })).finish());

        return canonicalizeTopLevelFields(encoded);
    } catch (error) {
        return fail(`failed to merge config.json: ${error instanceof Error ? error.message : String(error)}`);
    }
};

const isProcessRunning = (imageName: string): boolean => {
    const result = spawnSync("tasklist", ["/FI", `IMAGENAME eq ${imageName}`, "/NH"], { encoding: "utf8" });
    if (result.error || result.status !== ZERO) {
        fail(`failed to inspect processes with tasklist: ${result.error?.message ?? `exit ${String(result.status)}`}`);
    }

    return result.stdout.toLowerCase().includes(imageName.toLowerCase());
};

const stopServer = (): void => {
    if (!isProcessRunning(serverProcess)) {
        return;
    }

    const result = spawnSync("taskkill", ["/IM", serverProcess, "/F"], { stdio: "ignore" });
    if (result.status !== ZERO && isProcessRunning(serverProcess)) {
        fail(`failed to stop ${serverProcess}. Close it manually and run the task again.`);
    }
};

const readSettings = (): Record<string, unknown> => {
    if (!existsSync(configJsonPath)) {
        fail(`${configJsonPath} does not exist. Run "mise run mozkey-export" first.`);
    }

    try {
        return JSON.parse(readFileSync(configJsonPath, "utf8")) as Record<string, unknown>;
    } catch (error) {
        return fail(`failed to parse config.json: ${error instanceof Error ? error.message : String(error)}`);
    }
};

export {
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
};
