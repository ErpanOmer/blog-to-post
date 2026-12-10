import type { Env } from "@/worker/types";

const CHUNK_SIZE = 192 * 1024;
const MIGRATION_NAME = "legacy-kv-r2-to-d1-v1";

type StorageKind = "kv" | "r2";

function encodeChunk(bytes: Uint8Array): string {
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += 8192) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
	}
	return btoa(binary);
}

function decodeChunk(value: string): Uint8Array {
	const binary = atob(value);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export async function getStoredBytes(
	db: D1Database,
	kind: StorageKind,
	key: string,
): Promise<Uint8Array | null> {
	for (let attempt = 0; attempt < 3; attempt++) {
		const entry = await db.prepare(
			"SELECT size, expiration, revision FROM app_storage_entries WHERE kind = ? AND key = ?",
		).bind(kind, key).first<{ size: number; expiration: number | null; revision: string }>();
		if (!entry || (entry.expiration !== null && entry.expiration <= Math.floor(Date.now() / 1000))) return null;

		const result = new Uint8Array(entry.size);
		let offset = 0;
		let nextIndex = 0;
		while (offset < entry.size) {
			const rows = await db.prepare(
				"SELECT chunk_index, data FROM app_storage_chunks WHERE kind = ? AND key = ? AND revision = ? AND chunk_index >= ? ORDER BY chunk_index LIMIT 32",
			).bind(kind, key, entry.revision, nextIndex).all<{ chunk_index: number; data: string }>();
			if (!rows.results?.length) break;
			for (const row of rows.results) {
				if (row.chunk_index !== nextIndex) throw new Error("Stored data has missing chunks");
				const bytes = decodeChunk(row.data);
				if (offset + bytes.length > entry.size) throw new Error("Stored data has an invalid size");
				result.set(bytes, offset);
				offset += bytes.length;
				nextIndex++;
			}
		}
		const current = await db.prepare(
			"SELECT revision FROM app_storage_entries WHERE kind = ? AND key = ?",
		).bind(kind, key).first<{ revision: string }>();
		if (current?.revision !== entry.revision) continue;
		if (offset !== entry.size) throw new Error("Stored data is incomplete");
		return result;
	}
	throw new Error("Stored data changed during reading");
}

export function prepareStoredBytes(
	db: D1Database,
	kind: StorageKind,
	key: string,
	bytes: Uint8Array,
	options: { expiration?: number | null; metadata?: unknown } = {},
): D1PreparedStatement[] {
	const revision = crypto.randomUUID();
	const statements: D1PreparedStatement[] = [
		db.prepare(
			"INSERT INTO app_storage_entries (kind, key, expiration, metadata, size, revision) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(kind, key) DO UPDATE SET expiration = excluded.expiration, metadata = excluded.metadata, size = excluded.size, revision = excluded.revision",
		).bind(kind, key, options.expiration ?? null, options.metadata === undefined ? null : JSON.stringify(options.metadata), bytes.length, revision),
		db.prepare("DELETE FROM app_storage_chunks WHERE kind = ? AND key = ?").bind(kind, key),
	];
	for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
		statements.push(db.prepare(
			"INSERT INTO app_storage_chunks (kind, key, revision, chunk_index, data) VALUES (?, ?, ?, ?, ?)",
		).bind(kind, key, revision, offset / CHUNK_SIZE, encodeChunk(bytes.subarray(offset, offset + CHUNK_SIZE))));
	}
	return statements;
}

export async function putStoredBytes(
	db: D1Database,
	kind: StorageKind,
	key: string,
	bytes: Uint8Array,
	options: { expiration?: number | null; metadata?: unknown } = {},
): Promise<void> {
	await db.batch(prepareStoredBytes(db, kind, key, bytes, options));
}

export async function getStoredText(db: D1Database, kind: StorageKind, key: string): Promise<string | null> {
	const bytes = await getStoredBytes(db, kind, key);
	return bytes === null ? null : new TextDecoder().decode(bytes);
}

export async function putStoredText(
	db: D1Database,
	kind: StorageKind,
	key: string,
	value: string,
	options?: { expiration?: number | null; metadata?: unknown },
): Promise<void> {
	await putStoredBytes(db, kind, key, new TextEncoder().encode(value), options);
}

export async function deleteStoredEntry(
	db: D1Database,
	kind: StorageKind,
	key: string,
): Promise<void> {
	await db.prepare("DELETE FROM app_storage_entries WHERE kind = ? AND key = ?").bind(kind, key).run();
}

const unifiedStorageDatabases = new WeakSet<D1Database>();

export async function isUnifiedStorage(db: D1Database): Promise<boolean> {
	if (unifiedStorageDatabases.has(db)) {
		return true;
	}
	try {
		const migrated = Boolean(await db.prepare("SELECT 1 FROM app_storage_migrations WHERE name = ?")
			.bind(MIGRATION_NAME).first());
		if (migrated) {
			unifiedStorageDatabases.add(db);
		}
		return migrated;
	} catch (error) {
		if (error instanceof Error && /no such table: (?:main\.)?app_storage_migrations/i.test(error.message)) return false;
		throw error;
	}
}

export async function getAppValue(env: Env, key: string): Promise<string | null> {
	if (await isUnifiedStorage(env.DB)) return getStoredText(env.DB, "kv", key);
	return env.PROMPTS.get(key);
}

export async function putAppValue(env: Env, key: string, value: string): Promise<void> {
	if (await isUnifiedStorage(env.DB)) {
		await putStoredText(env.DB, "kv", key, value);
	} else {
		await env.PROMPTS.put(key, value);
	}
}
