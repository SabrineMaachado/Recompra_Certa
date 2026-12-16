// Campos usados pelo app (subconjunto). Leitura defensiva: a API pode acrescentar campos.
export interface NsOrderProduct {
  product_id: number;
  variant_id: number;
  quantity: number | string;
  price: string | number;
  name?: string;
}
export interface NsOrder {
  id: number;
  number?: number;
  customer?: { id: number; name?: string; email?: string; phone?: string } | null;
  products: NsOrderProduct[];
  created_at: string;
  paid_at?: string | null;
  payment_status?: string;
  status?: string;
  total?: string | number;
}
export interface NsCustomer {
  id: number;
  name?: string;
  email?: string;
  phone?: string | null;
  billing_phone?: string | null;
  default_address?: { phone?: string | null } | null;
  accepts_marketing?: boolean;
}
export interface NsProduct {
  id: number;
  name: unknown;
  categories?: Array<{ id: number; name: unknown }>;
}
export interface NsVariant {
  id: number;
  price: string | null;
  promotional_price?: string | null;
  stock: number | null;          // null = estoque infinito
  stock_management?: boolean;
}
export interface NsDraftOrder {
  id: number;
  checkout_url?: string;
  order_id?: number | null;
  [k: string]: unknown;
}
