import { existsSync, readFileSync } from "node:fs";
import protobuf, { type Field, type Type } from "protobufjs";
import { writeFile } from "node:fs/promises";

type ObjectValidator = (type: Type, settings: Record<string, unknown>, path: string) => void;
interface FieldValidation {
    field: Field;
    path: string;
    validateObject: ObjectValidator;
    value: unknown;
}

const ZERO = 0;
const EXIT_FAILURE = 1;
const MIN_INT32 = -2147483648;
const MAX_INT32 = 2147483647;
const MAX_UINT32 = 4294967295;
const INTEGER_PATTERN = /^-?\d+$/u;
const TAG_PATTERN = /^[A-Za-z0-9._-]+$/u;
const VERSION_PATTERN = /Vendored from koyasi777\/mozkey (?<tag>\S+)/u;

const fail = (message: string): never => {
    process.stderr.write(`error: ${message}\n`);
    process.exit(EXIT_FAILURE);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const validateTextPrimitive = (type: string, value: unknown, path: string): boolean => {
    switch (type) {
        case "bool":
            if (typeof value !== "boolean") {
                fail(`${path} must be true or false`);
            }

            return true;
        case "string":
            if (typeof value !== "string") {
                fail(`${path} must be a string`);
            }

            return true;
        case "bytes":
            if (typeof value !== "string" || Buffer.from(value, "base64").toString("base64") !== value) {
                fail(`${path} must be a base64 string`);
            }

            return true;
        case "uint32":
        case "fixed32":
            if (!Number.isInteger(value)) {
                fail(`${path} must be an integer between 0 and 4294967295`);
            } else if ((value as number) < ZERO || (value as number) > MAX_UINT32) {
                fail(`${path} must be an integer between 0 and 4294967295`);
            }

            return true;
        default:
            return false;
    }
};

const validateIntegerPrimitive = (type: string, value: unknown, path: string): boolean => {
    switch (type) {
        case "double":
        case "float":
            if (typeof value !== "number") {
                fail(`${path} must be a number`);
            }

            return true;
        case "int64":
        case "uint64":
        case "sint64":
        case "fixed64":
        case "sfixed64":
            if (typeof value === "string") {
                if (!INTEGER_PATTERN.test(value)) {
                    fail(`${path} must be an integer string or number`);
                }
            } else if (!Number.isInteger(value)) {
                fail(`${path} must be an integer string or number`);
            }

            return true;
        case "int32":
        case "sint32":
        case "sfixed32":
            if (!Number.isInteger(value)) {
                fail(`${path} must be a 32-bit signed integer`);
            } else if ((value as number) < MIN_INT32 || (value as number) > MAX_INT32) {
                fail(`${path} must be a 32-bit signed integer`);
            }

            return true;
        default:
            return false;
    }
};

const validateEnum = (type: protobuf.Enum, value: unknown, path: string): void => {
    if (typeof value === "string") {
        if (!Object.hasOwn(type.values, value)) {
            fail(`${path} must be one of: ${Object.keys(type.values).join(", ")}`);
        }
    } else if (typeof value === "number") {
        if (!Object.values(type.values).includes(value)) {
            fail(
                `${path} has an unknown enum value: ${String(value)}. Run "mise run mozkey-update-proto" to refresh the vendored proto.`
            );
        }
    } else {
        fail(`${path} must be an enum name or number`);
    }
};

const validateScalar = ({ field, path, validateObject, value }: FieldValidation): void => {
    const type = field.resolvedType;

    if (type instanceof protobuf.Type) {
        if (!isRecord(value)) return fail(`${path} must be an object`);

        validateObject(type, value, path);

        return;
    }

    if (type instanceof protobuf.Enum) {
        validateEnum(type, value, path);

        return;
    }

    const handled = validateTextPrimitive(field.type, value, path) || validateIntegerPrimitive(field.type, value, path);

    if (!handled) {
        fail(`${path} has an unsupported scalar type: ${field.type}`);
    }
};

const validateFieldValue = ({ field, path, validateObject, value }: FieldValidation): void => {
    if (value === null) return fail(`${path} must not be null`);

    if (field.map) {
        if (!isRecord(value)) return fail(`${path} must be an object`);

        for (const [key, item] of Object.entries(value)) {
            if (item === null) return fail(`${path}.${key} must not be null`);

            validateScalar({ field, path: `${path}.${key}`, validateObject, value: item });
        }

        return;
    }

    if (field.repeated) {
        if (!Array.isArray(value)) return fail(`${path} must be an array`);

        value.forEach((item: unknown, index: number) => {
            if (item === null) return fail(`${path}[${String(index)}] must not be null`);

            validateScalar({ field, path: `${path}[${String(index)}]`, validateObject, value: item });
        });

        return;
    }

    validateScalar({ field, path, validateObject, value });
};

const validateSettingsObject: ObjectValidator = (type, settings, path): void => {
    for (const [key, value] of Object.entries(settings)) {
        const prefix = path === "" ? "" : `${path}.`;
        if (path === "" && key === "generalConfig") {
            fail("config.json must not contain generalConfig; MozKey manages it as machine metadata");
        }

        if (!Object.hasOwn(type.fields, key)) return fail(`${prefix}${key} is not a field of ${type.name}`);

        const field = type.fields[key];
        if (!field) return fail(`${prefix}${key} is not a field of ${type.name}`);

        validateFieldValue({ field, path: `${prefix}${key}`, validateObject: validateSettingsObject, value });
    }
};

const validateSettings = (Config: Type, settings: unknown): void => {
    if (!isRecord(settings)) return fail("config.json must contain an object");

    validateSettingsObject(Config, settings, "");
};

const fetchLatestTag = async (): Promise<string> => {
    const response = await fetch("https://api.github.com/repos/koyasi777/mozkey/releases/latest", {
        headers: {
            "User-Agent": "dotfiles-mozkey-sync"
        }
    });

    if (!response.ok) {
        return fail(
            `failed to fetch the latest MozKey release (${String(response.status)}). Pass a tag explicitly: mise run mozkey-update-proto v1.1.0`
        );
    }

    const release = (await response.json()) as { tag_name?: string };
    const { tag_name: tagName } = release;
    if (!tagName) {
        return fail("the latest MozKey release has no tag");
    }

    return tagName;
};

const parseFieldCount = (source: string, tag: string): number => {
    try {
        const type = protobuf.parse(source).root.lookupType("mozc.config.Config");

        return Object.keys(type.fields).length;
    } catch (error) {
        return fail(
            `failed to parse config.proto for ${tag}: ${error instanceof Error ? error.message : String(error)}`
        );
    }
};

const previousTag = (protoPath: string): string => {
    if (!existsSync(protoPath)) {
        return "none";
    }

    const match = VERSION_PATTERN.exec(readFileSync(protoPath, "utf8"));

    return match?.groups?.["tag"] ?? "unknown";
};

const updateProto = async (tag: string | undefined, protoPath: string): Promise<void> => {
    const resolvedTag = tag ?? (await fetchLatestTag());
    if (!TAG_PATTERN.test(resolvedTag)) {
        fail(`invalid tag: ${resolvedTag}`);
    }

    const response = await fetch(
        `https://raw.githubusercontent.com/koyasi777/mozkey/${resolvedTag}/src/protocol/config.proto`
    );

    if (!response.ok) {
        fail(`failed to fetch config.proto for ${resolvedTag} (${String(response.status)})`);
    }

    const source = await response.text();
    const fieldCount = parseFieldCount(source, resolvedTag);
    const priorTag = previousTag(protoPath);
    if (!fieldCount) {
        fail(`config.proto for ${resolvedTag} has no Config fields`);
    }

    const header = [
        `// Vendored from koyasi777/mozkey ${resolvedTag} (src/protocol/config.proto).`,
        "// Update with: mise run mozkey-update-proto [tag]",
        "",
        ""
    ].join("\n");

    const content = source.endsWith("\n") ? source : `${source}\n`;
    await writeFile(protoPath, `${header}${content}`, "utf8");
    process.stdout.write(
        `mozkey: config.proto ${priorTag} -> ${resolvedTag} (${String(fieldCount)} fields). Review the diff and commit it.\n`
    );
};

export { fail, updateProto, validateSettings, validateSettingsObject };
