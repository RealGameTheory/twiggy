export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface User {
  id: string;
  email: string | null;
  name: string;
  diet: Diet;
  allergens: string[];
  /** Default spend per order in rupees. null = no personal limit (the ₹2,000 rule still applies). */
  budget: number | null;
  city: string;
  address_line: string;
  lat: number;
  lng: number;
  is_eval: boolean;
}
