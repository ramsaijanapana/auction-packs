// Shared by the tools: paths, JSON files, and a validator for the subset of JSON Schema that pack.schema.json uses.
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
export const toJson = (value) => JSON.stringify(value, null, 2) + '\n';

/** Through a temporary file, so that a stopped run never leaves half a pack behind. */
export async function writeAtomic(file, data) {
  await writeFile(file + '.tmp', data);
  await rename(file + '.tmp', file);
}

export async function packDirs(root) {
  const entries = await readdir(path.join(root, 'packs'), { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

export function validate(schema, value, at = '', top = schema) {
  if (schema.$ref) return validate(top.definitions[schema.$ref.split('/').pop()], value, at, top);
  const bad = (message) => [`${at || 'pack'}: ${message}`];
  if ('const' in schema && value !== schema.const) return bad(`must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) return bad(`must be one of ${schema.enum.join(', ')}`);
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (schema.type && schema.type !== type && !(schema.type === 'integer' && Number.isInteger(value))) return bad(`must be ${schema.type}`);
  const out = [];
  if (type === 'string') {
    if (value.length < (schema.minLength ?? 0)) out.push(...bad('is too short'));
    if (value.length > (schema.maxLength ?? Infinity)) out.push(...bad(`is longer than ${schema.maxLength}`));
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) out.push(...bad(`${JSON.stringify(value.slice(0, 40))} has the wrong form`));
  } else if (type === 'number') {
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) out.push(...bad(`must be between ${schema.minimum} and ${schema.maximum}`));
  } else if (type === 'array') {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) out.push(...bad(`has ${value.length} entries`));
    if (schema.items) value.forEach((v, i) => out.push(...validate(schema.items, v, `${at}[${i}]`, top)));
  } else if (type === 'object') {
    const known = schema.properties ?? {};
    for (const key of schema.required ?? []) if (!(key in value)) out.push(...bad(`"${key}" is missing`));
    for (const [key, v] of Object.entries(value)) {
      if (Object.hasOwn(known, key)) out.push(...validate(known[key], v, at ? `${at}.${key}` : key, top));
      else if (schema.additionalProperties === false) out.push(...bad(`"${key.slice(0, 40)}" is not part of the format`));
    }
  }
  return out;
}
