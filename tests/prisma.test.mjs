import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrisma, prismaModelNames } from '../skills/dbplan/scripts/lib/prisma.mjs';

// ---------------------------------------------------------------------------
// Helper to create a minimal model.mjs stub for testing when the real one
// doesn't exist yet. The real model.mjs will be used when available.
// ---------------------------------------------------------------------------

// These tests import from model.mjs which is written by another agent.
// If it doesn't exist, the tests will fail to import - that's expected
// until the other agent finishes.

test('prisma: empty schema', () => {
  const schema = parsePrisma([]);
  assert.equal(schema.dialect, 'postgres');
  assert.equal(schema.tables.length, 0);
  assert.equal(schema.enums.length, 0);
});

test('prisma: simple model with @id and @default', () => {
  const files = [{
    file: 'prisma/schema.prisma',
    text: `
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id    Int     @id @default(autoincrement())
  email String  @unique
  name  String?
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.dialect, 'postgres');
  assert.equal(schema.tables.length, 1);
  const t = schema.tables[0];
  assert.equal(t.name, 'User');
  assert.equal(t.id, 'User');
  assert.equal(t.columns.length, 3);
  assert.equal(t.columns[0].name, 'id');
  assert.equal(t.columns[0].type, 'integer');
  assert.equal(t.columns[0].primaryKey, true);
  assert.equal(t.columns[0].nullable, false);
  assert.equal(t.columns[1].name, 'email');
  assert.equal(t.columns[1].type, 'text');
  assert.equal(t.columns[1].unique, true);
  assert.equal(t.columns[2].name, 'name');
  assert.equal(t.columns[2].nullable, true);
  assert.deepEqual(t.primaryKey, ['id']);
});

test('prisma: @@map changes table name', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id Int @id
  @@map("users")
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].name, 'users');
  assert.equal(schema.tables[0].id, 'users');
});

test('prisma: @map changes column name', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id        Int    @id
  firstName String @map("first_name")
}
`,
  }];
  const schema = parsePrisma(files);
  const t = schema.tables[0];
  assert.equal(t.columns[1].name, 'first_name');
});

test('prisma: @@schema sets schema name', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id Int @id
  @@schema("auth")
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].schema, 'auth');
  assert.equal(schema.tables[0].id, 'auth.User');
});

test('prisma: @@id composite primary key', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model Like {
  userId Int
  postId Int
  @@id([userId, postId])
}
`,
  }];
  const schema = parsePrisma(files);
  const t = schema.tables[0];
  assert.deepEqual(t.primaryKey, ['userId', 'postId']);
  assert.equal(t.columns[0].primaryKey, true);
  assert.equal(t.columns[1].primaryKey, true);
});

test('prisma: @@unique composite unique', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id    Int    @id
  email String
  orgId Int
  @@unique([email, orgId])
}
`,
  }];
  const schema = parsePrisma(files);
  const t = schema.tables[0];
  assert.equal(t.uniques.length, 1);
  assert.deepEqual(t.uniques[0].columns, ['email', 'orgId']);
});

test('prisma: @@unique with map name', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id    Int    @id
  email String
  orgId Int
  @@unique([email, orgId], map: "user_email_org")
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].uniques[0].name, 'user_email_org');
});

test('prisma: @@index with map', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model Post {
  id       Int    @id
  title    String
  authorId Int
  @@index([authorId], map: "post_author_idx")
}
`,
  }];
  const schema = parsePrisma(files);
  const t = schema.tables[0];
  assert.equal(t.indexes.length, 1);
  assert.equal(t.indexes[0].name, 'post_author_idx');
  assert.deepEqual(t.indexes[0].columns, ['authorId']);
});

test('prisma: @relation with fields and references', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id       Int  @id
  authorId Int
  author   User @relation(fields: [authorId], references: [id])
}
`,
  }];
  const schema = parsePrisma(files);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys.length, 1);
  assert.deepEqual(post.foreignKeys[0].columns, ['authorId']);
  assert.equal(post.foreignKeys[0].refTable, 'User');
  assert.deepEqual(post.foreignKeys[0].refColumns, ['id']);
});

test('prisma: @relation with onDelete and onUpdate', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id       Int  @id
  authorId Int
  author   User @relation(fields: [authorId], references: [id], onDelete: Cascade, onUpdate: Restrict)
}
`,
  }];
  const schema = parsePrisma(files);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys[0].onDelete, 'cascade');
  assert.equal(post.foreignKeys[0].onUpdate, 'restrict');
});

test('prisma: @relation with name', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id       Int    @id
  posts    Post[] @relation("AuthoredPosts")
  likedPosts Post[] @relation("LikedPosts")
}

model Post {
  id       Int  @id
  authorId Int
  author   User @relation("AuthoredPosts", fields: [authorId], references: [id])
}
`,
  }];
  const schema = parsePrisma(files);
  const post = schema.tables.find(t => t.name === 'Post');
  assert.equal(post.foreignKeys[0].name, 'AuthoredPosts');
});

test('prisma: implicit many-to-many creates join table', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model Post {
  id         Int      @id
  categories Category[]
}

model Category {
  id    Int    @id
  posts Post[]
}
`,
  }];
  const schema = parsePrisma(files);
  const join = schema.tables.find(t => t.name === '_CategoryToPost');
  assert.ok(join, 'join table should exist');
  assert.equal(join.columns.length, 2);
  assert.equal(join.columns[0].name, 'A');
  assert.equal(join.columns[1].name, 'B');
  assert.deepEqual(join.primaryKey, ['A', 'B']);
  assert.equal(join.foreignKeys.length, 2);
  assert.equal(join.foreignKeys[0].refTable, 'Category');
  assert.equal(join.foreignKeys[1].refTable, 'Post');
});

test('prisma: enum with values', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

enum Role {
  USER
  ADMIN
}

model User {
  id   Int  @id
  role Role
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.enums.length, 1);
  assert.equal(schema.enums[0].name, 'Role');
  assert.deepEqual(schema.enums[0].values, ['USER', 'ADMIN']);
  const user = schema.tables[0];
  assert.equal(user.columns[1].enum, 'Role');
});

test('prisma: enum with @@map', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

enum Role {
  USER
  ADMIN
  @@map("user_role")
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.enums[0].name, 'user_role');
});

test('prisma: enum value with @map', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

enum Role {
  USER  @map("user")
  ADMIN @map("admin")
}
`,
  }];
  const schema = parsePrisma(files);
  assert.deepEqual(schema.enums[0].values, ['user', 'admin']);
});

test('prisma: @db native types', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id       Int    @id
  uuid     String @db.Uuid
  name     String @db.VarChar(255)
  metadata Json   @db.JsonB
}
`,
  }];
  const schema = parsePrisma(files);
  const t = schema.tables[0];
  assert.equal(t.columns[1].type, 'uuid');
  assert.equal(t.columns[2].type, 'varchar(255)');
  assert.equal(t.columns[3].type, 'jsonb');
});

test('prisma: mysql provider and types', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "mysql" }

model User {
  id    Int     @id @default(autoincrement())
  email String  @unique
  name  String?
  active Boolean @default(true)
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.dialect, 'mysql');
  const t = schema.tables[0];
  assert.equal(t.columns[0].type, 'int');
  assert.equal(t.columns[1].type, 'varchar(191)');
  assert.equal(t.columns[3].type, 'tinyint(1)');
});

test('prisma: sqlite provider and types', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "sqlite" }

model User {
  id    Int     @id @default(autoincrement())
  email String  @unique
  name  String?
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.dialect, 'sqlite');
  const t = schema.tables[0];
  assert.equal(t.columns[0].type, 'INTEGER');
  assert.equal(t.columns[1].type, 'TEXT');
});

test('prisma: cockroachdb maps to postgres', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "cockroachdb" }

model User {
  id Int @id
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.dialect, 'postgres');
});

test('prisma: unknown provider warns and defaults to postgres', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "mongodb" }

model User {
  id Int @id
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.dialect, 'postgres');
  assert.ok(schema.warnings.length > 0);
  assert.ok(schema.warnings[0].message.includes('mongodb'));
});

test('prisma: @updatedAt sets generated flag', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id        Int      @id
  updatedAt DateTime @updatedAt
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].columns[1].generated, true);
});

test('prisma: @@ignore skips model', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id Int @id
}

model Internal {
  id Int @id
  @@ignore
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables.length, 1);
  assert.equal(schema.tables[0].name, 'User');
});

test('prisma: /// doc comment becomes table comment', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

/// A user of the system
model User {
  id Int @id
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].comment, 'A user of the system');
});

test('prisma: /// doc comment on field becomes column comment', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id Int @id
  /// The user's email address
  email String @unique
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].columns[1].comment, "The user's email address");
});

test('prisma: view block', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

view UserInfo {
  id    Int    @unique
  email String
}
`,
  }];
  const schema = parsePrisma(files);
  const view = schema.tables.find(t => t.kind === 'view');
  assert.ok(view);
  assert.equal(view.name, 'UserInfo');
  assert.equal(view.columns.length, 2);
});

test('prisma: multi-file schema', () => {
  const files = [
    {
      file: 'prisma/schema.prisma',
      text: `
datasource db { provider = "postgresql" }
`,
    },
    {
      file: 'prisma/models/user.prisma',
      text: `
model User {
  id Int @id
}
`,
    },
    {
      file: 'prisma/models/post.prisma',
      text: `
model Post {
  id Int @id
}
`,
    },
  ];
  const schema = parsePrisma(files);
  assert.equal(schema.tables.length, 2);
  assert.equal(schema.sources.length, 3);
});

test('prisma: @default with various functions', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id        Int      @id @default(autoincrement())
  uuid      String   @default(uuid())
  createdAt DateTime @default(now())
  role      String   @default("user")
  active    Boolean  @default(true)
  score     Int      @default(0)
}
`,
  }];
  const schema = parsePrisma(files);
  const t = schema.tables[0];
  assert.equal(t.columns[0].default, 'autoincrement');
  assert.equal(t.columns[1].default, 'gen_random_uuid()');
  assert.equal(t.columns[2].default, 'now()');
  assert.equal(t.columns[3].default, "'user'");
  assert.equal(t.columns[4].default, 'true');
  assert.equal(t.columns[5].default, '0');
});

test('prisma: @default(dbgenerated)', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id Int @id @default(dbgenerated("gen_random_uuid()"))
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].columns[0].default, 'gen_random_uuid()');
});

test('prisma: list field type mapping', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model Post {
  id  Int      @id
  tags String[]
}
`,
  }];
  const schema = parsePrisma(files);
  const t = schema.tables[0];
  // List scalar fields become arrays in postgres
  assert.equal(t.columns[1].name, 'tags');
});

test('prisma: optional relation field', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id    Int    @id
  posts Post[]
}

model Post {
  id       Int  @id
  authorId Int?
  author   User? @relation(fields: [authorId], references: [id])
}
`,
  }];
  const schema = parsePrisma(files);
  const post = schema.tables.find(t => t.name === 'Post');
  const authorIdCol = post.columns.find(c => c.name === 'authorId');
  assert.equal(authorIdCol.nullable, true);
});

test('prisma: BigInt, Float, Decimal, Bytes, Json types', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model Data {
  id     Int     @id
  big    BigInt
  float  Float
  decimal Decimal
  bytes  Bytes
  json   Json
  date   DateTime
  bool   Boolean
}
`,
  }];
  const schema = parsePrisma(files);
  const t = schema.tables[0];
  assert.equal(t.columns[1].type, 'bigint');
  assert.equal(t.columns[2].type, 'double precision');
  assert.equal(t.columns[3].type, 'numeric');
  assert.equal(t.columns[4].type, 'bytea');
  assert.equal(t.columns[5].type, 'jsonb');
  assert.equal(t.columns[6].type, 'timestamp(3)');
  assert.equal(t.columns[7].type, 'boolean');
});

test('prisma: prismaModelNames returns model to table map', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id Int @id
  @@map("users")
}

model Post {
  id Int @id
}
`,
  }];
  const names = prismaModelNames(files);
  assert.equal(names.get('User'), 'users');
  assert.equal(names.get('Post'), 'Post');
});

test('prisma: prismaModelNames with @@schema', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id Int @id
  @@schema("auth")
  @@map("users")
}
`,
  }];
  const names = prismaModelNames(files);
  assert.equal(names.get('User'), 'auth.users');
});

test('prisma: @@index with multiple fields', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model Post {
  id       Int @id
  authorId Int
  category String
  @@index([authorId, category])
}
`,
  }];
  const schema = parsePrisma(files);
  assert.deepEqual(schema.tables[0].indexes[0].columns, ['authorId', 'category']);
});

test('prisma: @@index with type', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model Post {
  id    Int    @id
  title String
  @@index([title], type: Gin)
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].indexes[0].method, 'Gin');
});

test('prisma: self-relation', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id       Int   @id
  parentId Int?
  parent   User? @relation("Hierarchy", fields: [parentId], references: [id])
  children User[] @relation("Hierarchy")
}
`,
  }];
  const schema = parsePrisma(files);
  const user = schema.tables[0];
  assert.equal(user.foreignKeys.length, 1);
  assert.equal(user.foreignKeys[0].refTable, 'User');
});

test('prisma: one-to-one relation', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id      Int      @id
  profile Profile?
}

model Profile {
  id     Int  @id
  userId Int  @unique
  user   User @relation(fields: [userId], references: [id])
}
`,
  }];
  const schema = parsePrisma(files);
  const profile = schema.tables.find(t => t.name === 'Profile');
  assert.equal(profile.foreignKeys.length, 1);
  assert.equal(profile.columns.find(c => c.name === 'userId').unique, true);
});

test('prisma: bad input does not throw', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model {
  invalid syntax here
}

model User {
  id Int @id
`,
  }];
  // Should not throw
  const schema = parsePrisma(files);
  assert.ok(schema);
});

test('prisma: empty file does not throw', () => {
  const schema = parsePrisma([{ file: 'empty.prisma', text: '' }]);
  assert.equal(schema.tables.length, 0);
});

test('prisma: generator block is skipped', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

generator client {
  provider = "prisma-client-js"
}

model User {
  id Int @id
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables.length, 1);
});

test('prisma: type block (composite) is skipped', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "mongodb" }

type Address {
  street String
  city   String
}

model User {
  id Int @id
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables.length, 1);
});

test('prisma: field with @ignore is skipped', () => {
  const files = [{
    file: 'schema.prisma',
    text: `
datasource db { provider = "postgresql" }

model User {
  id     Int    @id
  secret String @ignore
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.tables[0].columns.length, 1);
});

test('prisma: T3 app stack sample', () => {
  const files = [{
    file: 'prisma/schema.prisma',
    text: `
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

model Post {
  id        Int      @id @default(autoincrement())
  name      String
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  createdBy   User   @relation(fields: [createdById], references: [id])
  createdById String

  @@index([name])
}

model User {
  id            String    @id @default(cuid())
  name          String?
  email         String?   @unique
  emailVerified DateTime?
  image         String?
  posts         Post[]
  accounts      Account[]
  sessions      Session[]
}

model Account {
  id                String  @id @default(cuid())
  userId            String
  type              String
  provider          String
  providerAccountId String
  refresh_token     String? @db.Text
  access_token      String? @db.Text
  expires_at        Int?
  token_type        String?
  scope             String?
  id_token          String? @db.Text
  session_state     String?
  user              User    @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([provider, providerAccountId])
}

model Session {
  id           String   @id @default(cuid())
  sessionToken String   @unique
  userId       String
  expires      DateTime
  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)
}

model VerificationToken {
  identifier String
  token      String   @unique
  expires    DateTime

  @@unique([identifier, token])
}
`,
  }];
  const schema = parsePrisma(files);
  assert.equal(schema.dialect, 'postgres');
  assert.equal(schema.tables.length, 5);

  const post = schema.tables.find(t => t.name === 'Post');
  assert.ok(post);
  assert.equal(post.foreignKeys.length, 1);
  assert.equal(post.foreignKeys[0].refTable, 'User');
  assert.equal(post.indexes.length, 1);

  const account = schema.tables.find(t => t.name === 'Account');
  assert.ok(account);
  assert.equal(account.foreignKeys[0].onDelete, 'cascade');
  assert.equal(account.uniques.length, 1);
  assert.deepEqual(account.uniques[0].columns, ['provider', 'providerAccountId']);

  const vt = schema.tables.find(t => t.name === 'VerificationToken');
  assert.ok(vt);
  const vtComposite = vt.uniques.find(u => u.columns.length === 2);
  assert.ok(vtComposite);
  assert.deepEqual(vtComposite.columns, ['identifier', 'token']);
});
