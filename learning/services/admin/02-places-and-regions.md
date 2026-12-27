# 02. Recommended places, regions and organizations

Previous: [Reports and the audit log](01-reports.md) · [Index](README.md) · Next: [The dashboard](03-dashboard.md)

Admins keep three shared lists. Members see one of them: places to choose while creating an event.

## Before and after

| Before | Now |
| --- | --- |
| The place of an event was always typed by hand | **Recommended places** and **Places near me** fill it in |
| Settings pages asked for a raw region code or organization ID | The field suggests saved names |
| Audit listed report decisions only | It also lists changes to these three lists |

## Ana chooses a place

1. Ana opens **New event** and presses **Places near me**. The browser asks for permission, once and only now.
2. The app rounds the position to three decimals, about 100 metres, and sends it to `POST /v1/places/suggestions`.
3. The service returns at most ten places, the closest first.
4. Ana presses "Riverside park · River Road · 420 m". The Place field becomes "Riverside park, River Road", and Ana can still edit it.

**Why POST for something that only reads?** A GET would carry the position in the address, and servers write addresses into log files. A body is not logged. The service does not store the position either.

If Ana refuses the permission, the list still appears, sorted by name.

## Distance on a round earth

From [catalog.ts](../../../services/admin/src/catalog.ts):

```sql
12742017.6*asin(sqrt(least(1,
  power(sin(radians(latitude-$1::float8)/2),2)
  +cos(radians($1::float8))*cos(radians(latitude))*power(sin(radians(longitude-$2::float8)/2),2))))
```

This is the *haversine* formula. `radians` turns degrees into the unit that `sin` and `cos` expect, and 12742017.6 is twice the radius of the earth in metres. `least(1, …)` matters because computers round: a value of 1.0000000000000002 would make `asin` fail.

A few hundred places can be sorted this way in a moment. With many thousands, add an index that narrows the area first.

## Turning a database error into an answer

```ts
if (code === '23505') throw new AdminError(409, 'ALREADY_EXISTS');
if (code === '23503') throw new AdminError(400, 'UNKNOWN_REGION');
```

PostgreSQL gives every kind of error a fixed code. `23505` means a unique index refused a duplicate. `23503` means a foreign key points at a row that does not exist. Checking first with a SELECT would leave a gap in which two admins could both add the same place.

## Limits

- Places are hidden, never deleted, so an old event keeps its text and the log keeps its meaning.
- A place is only text in the event. Changing the place later does not change the event.
- Adding an organization does not put a circle into it. It only names the ID that settings use.
- Only global admins can change these lists.

## Check it

`tests/admin-reports-db.test.ts` covers the lists with `ADMIN_TEST_URL`.

**Exercise:** add a "category" such as Park or Cafe. Which files change, from the table to the button?

**Interview question:** why round the position before sending it?
