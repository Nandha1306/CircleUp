import type { Pool, PoolClient } from 'pg';
import { AdminError, fields, idText, transaction } from './reports.js';

/** How many places one member request returns. */
const NEAREST = 10;

/** A place admins recommend for events. */
export interface Place {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  active: boolean;
}

/** A named organization, such as a school, in one region. */
export interface Organization {
  id: string;
  name: string;
  region: string;
}

/** Return trimmed text of the allowed length. */
function text(value: unknown, max: number): string {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result || result.length > max) throw new AdminError(400, 'INVALID_REQUEST');

  return result;
}

/** Check one coordinate. */
function coordinate(value: unknown, limit: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) {
    throw new AdminError(400, 'INVALID_REQUEST');
  }

  return value;
}

/** Save one change together with its audit row; a duplicate name becomes a clear refusal. */
async function change<T extends { id: string }>(
  pool: Pool,
  actorId: string,
  action: string,
  work: (db: PoolClient) => Promise<T | undefined>,
): Promise<T> {
  try {
    return await transaction(pool, async db => {
      const row = await work(db);
      if (!row) throw new AdminError(404, 'NOT_FOUND');

      await db.query('INSERT INTO catalog_changes(actor_id,action,resource_id) VALUES ($1,$2,$3)', [
        actorId,
        action,
        row.id,
      ]);

      return row;
    });
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === '23505') throw new AdminError(409, 'ALREADY_EXISTS');
    if (code === '23503') throw new AdminError(400, 'UNKNOWN_REGION');
    throw error;
  }
}

const placeColumns = 'id,name,address,latitude,longitude,active';

/** Every place, for admins. */
export async function listPlaces(pool: Pool): Promise<{ items: Place[] }> {
  return { items: (await pool.query<Place>(`SELECT ${placeColumns} FROM places ORDER BY lower(name),id`)).rows };
}

/** Add a place, or change one when an id is given. */
export function savePlace(pool: Pool, actorId: string, body: unknown, id?: unknown): Promise<Place> {
  const names = ['name', 'address', 'latitude', 'longitude'];
  const input = fields(body, id === undefined ? names : [...names, 'active']);
  const values = [
    text(input.name, 80),
    text(input.address, 110),
    coordinate(input.latitude, 90),
    coordinate(input.longitude, 180),
  ];

  if (id === undefined) {
    return change(pool, actorId, 'place.added', async db =>
      (
        await db.query<Place>(
          `INSERT INTO places(name,address,latitude,longitude) VALUES ($1,$2,$3,$4) RETURNING ${placeColumns}`,
          values,
        )
      ).rows[0],
    );
  }

  if (typeof input.active !== 'boolean') throw new AdminError(400, 'INVALID_REQUEST');

  return change(pool, actorId, 'place.changed', async db =>
    (
      await db.query<Place>(
        `UPDATE places SET name=$1,address=$2,latitude=$3,longitude=$4,active=$5 WHERE id=$6 RETURNING ${placeColumns}`,
        [...values, input.active, idText(id)],
      )
    ).rows[0],
  );
}

/** Active places for a member: the closest first when a position is given, otherwise by name. */
export async function suggestPlaces(pool: Pool, body: unknown) {
  const near = body && Object.keys(body).length ? fields(body, ['latitude', 'longitude']) : undefined;
  const position = near && [coordinate(near.latitude, 90), coordinate(near.longitude, 180)];

  // Haversine formula: the distance over the round earth, in metres. LEAST guards against rounding above 1.
  const { rows } = await pool.query<{ id: string; name: string; address: string; distance: number | null }>(
    `SELECT id,name,address,CASE WHEN $1::float8 IS NULL THEN NULL ELSE 12742017.6*asin(sqrt(least(1,
        power(sin(radians(latitude-$1::float8)/2),2)
        +cos(radians($1::float8))*cos(radians(latitude))*power(sin(radians(longitude-$2::float8)/2),2)))) END AS distance
     FROM places WHERE active ORDER BY distance NULLS LAST,lower(name),id LIMIT $3`,
    [position?.[0] ?? null, position?.[1] ?? null, NEAREST],
  );

  return {
    items: rows.map(({ distance, ...place }) => ({
      ...place,
      ...(distance === null ? {} : { distanceMeters: Math.round(distance) }),
    })),
  };
}

/** Every region with its two-letter code. */
export async function listRegions(pool: Pool) {
  return { items: (await pool.query<{ code: string; name: string }>('SELECT code,name FROM regions ORDER BY code')).rows };
}

/** Add a region or rename it. */
export async function saveRegion(pool: Pool, actorId: string, code: unknown, body: unknown) {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) throw new AdminError(400, 'INVALID_REQUEST');

  const name = text(fields(body, ['name']).name, 80);
  const { id } = await change(pool, actorId, 'region.saved', async db =>
    (
      await db.query<{ id: string }>(
        'INSERT INTO regions(code,name) VALUES ($1,$2) ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING code AS id',
        [code, name],
      )
    ).rows[0],
  );

  return { code: id, name };
}

/** Every organization with its region. */
export async function listOrganizations(pool: Pool) {
  return {
    items: (
      await pool.query<{ id: string; name: string; region: string }>(
        'SELECT id,name,region FROM organizations ORDER BY lower(name),id',
      )
    ).rows,
  };
}

/** One organization, or nothing when the id is unknown. */
export async function findOrganization(pool: Pool, id: string): Promise<Organization | undefined> {
  const { rows } = await pool.query<Organization>(
    'SELECT id,name,region FROM organizations WHERE id=$1',
    [id],
  );

  return rows[0];
}

/** One bounded organization metadata page; an empty region selects every region. */
export async function organizationPage(
  pool: Pool,
  region: string,
  after: string | undefined,
  limit: number,
): Promise<Organization[]> {
  const { rows } = await pool.query<Organization>(
    `SELECT id,name,region FROM organizations
     WHERE ($1='' OR region=$1) AND ($2::uuid IS NULL OR id>$2::uuid)
     ORDER BY id LIMIT $3`,
    [region, after ?? null, limit],
  );

  return rows;
}

/** The organizations of one region, by name. */
export async function organizationsInRegion(pool: Pool, region: string): Promise<Organization[]> {
  const { rows } = await pool.query<Organization>(
    'SELECT id,name,region FROM organizations WHERE region=$1 ORDER BY lower(name),id',
    [region],
  );

  return rows;
}

/** Add an organization, or rename one when an id is given. */
export function saveOrganization(pool: Pool, actorId: string, body: unknown, id?: unknown) {
  type Row = { id: string; name: string; region: string };
  const input = fields(body, id === undefined ? ['name', 'region'] : ['name']);
  const name = text(input.name, 120);

  if (id === undefined) {
    if (typeof input.region !== 'string') throw new AdminError(400, 'INVALID_REQUEST');

    return change(pool, actorId, 'organization.added', async db =>
      (await db.query<Row>('INSERT INTO organizations(name,region) VALUES ($1,$2) RETURNING id,name,region', [name, input.region])).rows[0],
    );
  }

  return change(pool, actorId, 'organization.renamed', async db =>
    (await db.query<Row>('UPDATE organizations SET name=$1 WHERE id=$2 RETURNING id,name,region', [name, idText(id)])).rows[0],
  );
}
