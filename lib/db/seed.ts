import type { Db } from "./client";
import restaurants from "@/data/restaurants.json";
import dishes from "@/data/dishes.json";

/** Idempotent: ids are kept exactly as shipped (R001..R120, D0001..D3000). */
export async function seedCatalogue(db: Db) {
  await db.query(
    `INSERT INTO restaurants (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
     SELECT id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band
     FROM jsonb_to_recordset($1::jsonb) AS x(
       id text, name text, city text, cuisine text, description text, lat double precision,
       lng double precision, rating real, open_hours text, is_open boolean, price_band integer)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(restaurants)],
  );
  const all = dishes as unknown[];
  for (let i = 0; i < all.length; i += 750) {
    await db.query(
      `INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
       SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating
       FROM jsonb_to_recordset($1::jsonb) AS x(
         id text, restaurant_id text, name text, veg_type text, jain_friendly boolean, spice_level integer,
         allergens jsonb, price integer, prep_minutes integer, rating real)
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(all.slice(i, i + 750))],
    );
  }
}
