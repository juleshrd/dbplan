CREATE SCHEMA inventory;
CREATE TABLE inventory.nodes (
  site_id integer NOT NULL,
  node_id integer NOT NULL,
  parent_site integer,
  parent_node integer,
  owner_id uuid REFERENCES auth.users(id),
  "</script><img src=x>" text,
  CONSTRAINT node_pk PRIMARY KEY (site_id, node_id),
  CONSTRAINT parent_fk FOREIGN KEY (parent_site, parent_node) REFERENCES inventory.nodes(site_id, node_id)
);
CREATE TABLE customers (id integer PRIMARY KEY);
CREATE TABLE shipments (
  id integer PRIMARY KEY,
  target_site integer NOT NULL,
  target_node integer NOT NULL,
  customer_id integer NOT NULL,
  UNIQUE (target_site, target_node),
  CONSTRAINT target_fk FOREIGN KEY (target_site, target_node) REFERENCES inventory.nodes(site_id, node_id)
);
CREATE VIEW shipped_nodes AS SELECT target_site, target_node FROM shipments;
CREATE TABLE inventory.identifiers ("Code" integer PRIMARY KEY, code text, "Token" text UNIQUE, token text);
CREATE TABLE named_refs (id integer PRIMARY KEY, target integer REFERENCES inventory.identifiers("Code"));
