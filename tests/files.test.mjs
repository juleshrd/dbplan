import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listFiles, findSources, readSchema, upPart } from '../skills/dbplan/scripts/lib/files.mjs';

// ---------------------------------------------------------------------------
// Test fixture helpers
// ---------------------------------------------------------------------------

function makeTempDir() {
  const dir = join(tmpdir(), `dbplan-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeFile(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

function cleanup(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}

// ---------------------------------------------------------------------------
// upPart tests
// ---------------------------------------------------------------------------

test('files: upPart extracts dbmate up section', () => {
  const text = `-- migrate:up
CREATE TABLE users (id INT PRIMARY KEY);

-- migrate:down
DROP TABLE users;
`;
  const up = upPart(text);
  assert.ok(up.includes('CREATE TABLE users'));
  assert.ok(!up.includes('DROP TABLE'));
});

test('files: upPart extracts goose up section', () => {
  const text = `-- +goose Up
CREATE TABLE users (id INT PRIMARY KEY);

-- +goose Down
DROP TABLE users;
`;
  const up = upPart(text);
  assert.ok(up.includes('CREATE TABLE users'));
  assert.ok(!up.includes('DROP TABLE'));
});

test('files: upPart returns whole text when no markers', () => {
  const text = 'CREATE TABLE users (id INT);';
  assert.equal(upPart(text), text);
});

test('files: upPart with only up marker (no down)', () => {
  const text = `-- migrate:up
CREATE TABLE users (id INT);`;
  const up = upPart(text);
  assert.ok(up.includes('CREATE TABLE'));
});

// ---------------------------------------------------------------------------
// listFiles tests
// ---------------------------------------------------------------------------

test('files: listFiles walks directory', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'src/app.ts', 'code');
    writeFile(dir, 'src/db/schema.ts', 'code');
    writeFile(dir, 'README.md', 'readme');
    const files = listFiles(dir);
    assert.ok(files.includes('src/app.ts'));
    assert.ok(files.includes('src/db/schema.ts'));
    assert.ok(files.includes('README.md'));
  } finally {
    cleanup(dir);
  }
});

test('files: listFiles skips node_modules', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'src/app.ts', 'code');
    writeFile(dir, 'node_modules/pkg/index.js', 'code');
    const files = listFiles(dir);
    assert.ok(files.includes('src/app.ts'));
    assert.ok(!files.some(f => f.includes('node_modules')));
  } finally {
    cleanup(dir);
  }
});

test('files: listFiles skips dist and build', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'src/app.ts', 'code');
    writeFile(dir, 'dist/bundle.js', 'code');
    writeFile(dir, 'build/output.js', 'code');
    const files = listFiles(dir);
    assert.ok(files.includes('src/app.ts'));
    assert.ok(!files.some(f => f.startsWith('dist/')));
    assert.ok(!files.some(f => f.startsWith('build/')));
  } finally {
    cleanup(dir);
  }
});

test('files: listFiles skips binary extensions', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'src/app.ts', 'code');
    writeFile(dir, 'assets/logo.png', 'binary');
    writeFile(dir, 'assets/font.woff2', 'binary');
    const files = listFiles(dir);
    assert.ok(files.includes('src/app.ts'));
    assert.ok(!files.some(f => f.endsWith('.png')));
    assert.ok(!files.some(f => f.endsWith('.woff2')));
  } finally {
    cleanup(dir);
  }
});

// ---------------------------------------------------------------------------
// findSources tests
// ---------------------------------------------------------------------------

test('files: findSources finds supabase migrations', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'supabase/migrations/20240101000000_init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'supabase/migrations/20240102000000_add_posts.sql', 'CREATE TABLE posts (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 2);
    assert.equal(sources.sql[0].file, 'supabase/migrations/20240101000000_init.sql');
    assert.equal(sources.sql[1].file, 'supabase/migrations/20240102000000_add_posts.sql');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds supabase schemas when no migrations', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'supabase/schemas/users.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'supabase/schemas/posts.sql', 'CREATE TABLE posts (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 2);
    assert.ok(sources.notes.some(n => n.includes('schemas')));
  } finally {
    cleanup(dir);
  }
});

test('files: findSources prefers migrations over schemas', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'supabase/migrations/001_init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'supabase/schemas/ignored.sql', 'CREATE TABLE ignored (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 1);
    assert.equal(sources.sql[0].file, 'supabase/migrations/001_init.sql');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds prisma schema', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'prisma/schema.prisma', 'model User { id Int @id }');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.prisma.length, 1);
    assert.equal(sources.prisma[0].file, 'prisma/schema.prisma');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds prisma multi-file schema', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'prisma/schema/user.prisma', 'model User { id Int @id }');
    writeFile(dir, 'prisma/schema/post.prisma', 'model Post { id Int @id }');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.prisma.length, 2);
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds prisma migrations', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'prisma/migrations/20240101000000_init/migration.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'prisma/migrations/20240102000000_add_posts/migration.sql', 'CREATE TABLE posts (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 2);
    assert.equal(sources.sql[0].file, 'prisma/migrations/20240101000000_init/migration.sql');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds drizzle sql with journal order', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'drizzle/0000_init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'drizzle/0001_posts.sql', 'CREATE TABLE posts (id INT);');
    writeFile(dir, 'drizzle/meta/_journal.json', JSON.stringify({
      entries: [
        { tag: '0000_init' },
        { tag: '0001_posts' },
      ],
    }));
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 2);
    assert.equal(sources.sql[0].file, 'drizzle/0000_init.sql');
    assert.equal(sources.sql[1].file, 'drizzle/0001_posts.sql');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds D1 migrations', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'migrations/0001_init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'migrations/0002_posts.sql', 'CREATE TABLE posts (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 2);
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds db/migrate', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'db/migrate/001_init.sql', 'CREATE TABLE users (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 1);
    assert.equal(sources.sql[0].file, 'db/migrate/001_init.sql');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds schema.sql dump', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'db/schema.sql', 'CREATE TABLE users (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 1);
    assert.equal(sources.sql[0].file, 'db/schema.sql');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds structure.sql', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'structure.sql', 'CREATE TABLE users (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 1);
  } finally {
    cleanup(dir);
  }
});

test('files: findSources golang-migrate up only, never down', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'migrations/001_init.up.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'migrations/001_init.down.sql', 'DROP TABLE users;');
    writeFile(dir, 'migrations/002_posts.up.sql', 'CREATE TABLE posts (id INT);');
    writeFile(dir, 'migrations/002_posts.down.sql', 'DROP TABLE posts;');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql.length, 2);
    assert.ok(!sources.sql.some(s => s.file.includes('.down.')));
    assert.ok(sources.notes.some(n => n.includes('down')));
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds dbmate files', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'db/migrate/20240101000000_init.sql', `-- migrate:up
CREATE TABLE users (id INT);
-- migrate:down
DROP TABLE users;`);
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.ok(sources.sql.length >= 1);
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds goose files', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'migrations/00001_init.sql', `-- +goose Up
CREATE TABLE users (id INT);
-- +goose Down
DROP TABLE users;`);
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.ok(sources.sql.length >= 1);
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds Flyway V files in numeric order', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'migrations/V2__add_posts.sql', 'CREATE TABLE posts (id INT);');
    writeFile(dir, 'migrations/V1__init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'migrations/V10__add_comments.sql', 'CREATE TABLE comments (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    const flywayFiles = sources.sql.filter(s => s.file.includes('/V'));
    assert.equal(flywayFiles.length, 3);
    // V1, V2, V10 (numeric order, not string order)
    assert.equal(flywayFiles[0].file, 'migrations/V1__init.sql');
    assert.equal(flywayFiles[1].file, 'migrations/V2__add_posts.sql');
    assert.equal(flywayFiles[2].file, 'migrations/V10__add_comments.sql');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources Flyway R files after V files', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'migrations/V1__init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'migrations/R__views.sql', 'CREATE VIEW v AS SELECT 1;');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    const vIdx = sources.sql.findIndex(s => s.file.includes('V1__'));
    const rIdx = sources.sql.findIndex(s => s.file.includes('R__'));
    assert.ok(vIdx < rIdx);
  } finally {
    cleanup(dir);
  }
});

test('files: findSources skips seeds', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'supabase/migrations/001_init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'supabase/seed.sql', 'INSERT INTO users VALUES (1);');
    writeFile(dir, 'seeds/data.sql', 'INSERT INTO users VALUES (2);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.ok(!sources.sql.some(s => s.file.includes('seed')));
  } finally {
    cleanup(dir);
  }
});

test('files: findSources skips tests and fixtures', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'migrations/001_init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'tests/fixtures/sample.sql', 'CREATE TABLE test (id INT);');
    writeFile(dir, '__tests__/data.sql', 'CREATE TABLE test2 (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.ok(!sources.sql.some(s => s.file.includes('fixtures')));
    assert.ok(!sources.sql.some(s => s.file.includes('__tests__')));
  } finally {
    cleanup(dir);
  }
});

test('files: migrations win over dump with note', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'supabase/migrations/001_init.sql', 'CREATE TABLE users (id INT);');
    writeFile(dir, 'schema.sql', 'CREATE TABLE users (id INT); CREATE TABLE posts (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.ok(!sources.sql.some(s => s.file === 'schema.sql'));
    assert.ok(sources.notes.some(n => n.includes('schema.sql') && n.includes('priority')));
  } finally {
    cleanup(dir);
  }
});

test('files: findSources finds drizzle TS schema files', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'src/db/schema.ts', `
import { pgTable, integer } from 'drizzle-orm/pg-core';
export const users = pgTable('users', { id: integer('id').primaryKey() });
`);
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.ok(sources.drizzle.length >= 1);
    assert.ok(sources.drizzle.some(d => d.file === 'src/db/schema.ts'));
  } finally {
    cleanup(dir);
  }
});

test('files: numeric ordering of migrations', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'migrations/10_add_comments.sql', 'CREATE TABLE comments (id INT);');
    writeFile(dir, 'migrations/2_add_posts.sql', 'CREATE TABLE posts (id INT);');
    writeFile(dir, 'migrations/1_init.sql', 'CREATE TABLE users (id INT);');
    const files = listFiles(dir);
    const sources = findSources(dir, files);
    assert.equal(sources.sql[0].file, 'migrations/1_init.sql');
    assert.equal(sources.sql[1].file, 'migrations/2_add_posts.sql');
    assert.equal(sources.sql[2].file, 'migrations/10_add_comments.sql');
  } finally {
    cleanup(dir);
  }
});

test('files: findSources keeps cross-tool SQL precedence and sorting', () => {
  const files = [
    'migrations/V2__flyway.sql',
    'db/migrate/002_db.sql',
    'migrations/002_d1.sql',
    'prisma/migrations/20240102_init/migration.sql',
    'supabase/migrations/002_two.sql',
    'drizzle/0001_posts.sql',
    'custom.sql',
    'migrations/001_one.up.sql',
    'supabase/migrations/001_one.sql',
    'drizzle/0000_init.sql',
    'migrations/001_d1.sql',
    'db/migrate/001_db.sql',
    'prisma/migrations/20240101_init/migration.sql',
    'migrations/R__repeat.sql',
    'migrations/V1__flyway.sql',
    'migrations/prisma_003.sql',
    'migrations/supabase_004.sql',
    'schema.sql',
  ];
  const sources = findSources('/snapshot', files, file =>
    file === 'custom.sql' ? '-- migrate:up\nselect 1;' : 'select 1;'
  );
  assert.deepEqual(sources.sql.map(s => s.file), [
    'supabase/migrations/001_one.sql',
    'supabase/migrations/002_two.sql',
    'prisma/migrations/20240101_init/migration.sql',
    'prisma/migrations/20240102_init/migration.sql',
    'drizzle/0000_init.sql',
    'drizzle/0001_posts.sql',
    'migrations/001_d1.sql',
    'migrations/002_d1.sql',
    'db/migrate/001_db.sql',
    'db/migrate/002_db.sql',
    'migrations/prisma_003.sql',
    'migrations/supabase_004.sql',
    'migrations/001_one.up.sql',
    'custom.sql',
    'migrations/V1__flyway.sql',
    'migrations/V2__flyway.sql',
    'migrations/R__repeat.sql',
  ]);
  assert.deepEqual(sources.notes, [
    'Ignoring schema.sql (migrations take priority over full dumps)',
  ]);
});

test('files: findSources keeps drizzle journal order with duplicate inputs', () => {
  const files = [
    'drizzle/0000_init.sql',
    'drizzle/0001_posts.sql',
    'drizzle/0002_extra.sql',
    'drizzle/0001_posts.sql',
    'drizzle/meta/_journal.json',
  ];
  const snapshot = new Map([
    ['drizzle/meta/_journal.json', JSON.stringify({
      entries: [
        { tag: '0001_posts' },
        { tag: 'missing' },
        { tag: '0001_posts' },
        { tag: '0000_init' },
      ],
    })],
    ['drizzle/0000_init.sql', 'select 1;'],
    ['drizzle/0001_posts.sql', 'select 1;'],
    ['drizzle/0002_extra.sql', 'select 1;'],
  ]);
  const sources = findSources('/snapshot', files, {
    readText: file => snapshot.get(file),
  });
  assert.deepEqual(sources.sql.map(s => s.file), [
    'drizzle/0001_posts.sql',
    'drizzle/0000_init.sql',
    'drizzle/0002_extra.sql',
  ]);
});

test('files: findSources preserves duplicate and snapshot reader behavior', () => {
  const files = [
    'prisma/schema.prisma',
    'prisma/schema.prisma',
    'src/db/schema.ts',
    'src/db/schema.ts',
    'migrations/001_init.sql',
    'migrations/001_init.sql',
    'schema.sql',
    'schema.sql',
  ];
  const snapshot = new Map([
    ['prisma/schema.prisma', 'model User { id Int @id }'],
    ['src/db/schema.ts', "import { pgTable } from 'drizzle-orm/pg-core'; export const users = pgTable('users', {});"],
    ['migrations/001_init.sql', 'select 1;'],
    ['schema.sql', 'select 1;'],
  ]);
  const sources = findSources('/snapshot', files, file => snapshot.get(file));
  assert.deepEqual(sources, {
    sql: [{ file: 'migrations/001_init.sql', kind: 'sql' }],
    prisma: [
      { file: 'prisma/schema.prisma', kind: 'prisma' },
      { file: 'prisma/schema.prisma', kind: 'prisma' },
    ],
    drizzle: [
      { file: 'src/db/schema.ts', kind: 'drizzle' },
      { file: 'src/db/schema.ts', kind: 'drizzle' },
    ],
    notes: [
      'Ignoring schema.sql (migrations take priority over full dumps)',
      'Ignoring schema.sql (migrations take priority over full dumps)',
    ],
  });
});

// ---------------------------------------------------------------------------
// readSchema tests
// ---------------------------------------------------------------------------

test('files: readSchema with prisma schema', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'prisma/schema.prisma', `
datasource db { provider = "postgresql" }
model User {
  id Int @id
  email String @unique
}
`);
    const schema = readSchema(dir);
    assert.equal(schema.dialect, 'postgres');
    assert.ok(schema.tables.length >= 1);
    assert.ok(schema.notes !== undefined);
  } finally {
    cleanup(dir);
  }
});

test('files: readSchema with SQL only', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'schema.sql', `
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE
);
`);
    const schema = readSchema(dir);
    assert.ok(schema.tables.length >= 1);
  } finally {
    cleanup(dir);
  }
});

test('files: readSchema with no sources', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'README.md', 'hello');
    const schema = readSchema(dir);
    assert.equal(schema.tables.length, 0);
    assert.ok(schema.notes.some(n => n.includes('No database')));
  } finally {
    cleanup(dir);
  }
});

test('files: readSchema with --source option', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'apps/a/prisma/schema.prisma', `
datasource db { provider = "postgresql" }
model User { id Int @id }
`);
    writeFile(dir, 'apps/b/prisma/schema.prisma', `
datasource db { provider = "postgresql" }
model Post { id Int @id }
model Comment { id Int @id }
`);
    const schema = readSchema(dir, { source: 'apps/a' });
    const names = schema.tables.map(t => t.name);
    assert.ok(names.includes('User'));
    assert.ok(!names.includes('Post'));
  } finally {
    cleanup(dir);
  }
});

test('files: readSchema detects multiple databases and notes others', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'apps/a/prisma/schema.prisma', `
datasource db { provider = "postgresql" }
model User { id Int @id }
`);
    writeFile(dir, 'apps/b/prisma/schema.prisma', `
datasource db { provider = "postgresql" }
model Post { id Int @id }
model Comment { id Int @id }
model Tag { id Int @id }
`);
    const schema = readSchema(dir);
    // Should pick the one with more tables (apps/b with 3)
    assert.ok(schema.notes.some(n => n.includes('Multiple databases') || n.includes('--source')));
  } finally {
    cleanup(dir);
  }
});

test('files: readSchema merges SQL migrations with prisma', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'prisma/schema.prisma', `
datasource db { provider = "postgresql" }
model User {
  id Int @id
  email String @unique
}
`);
    writeFile(dir, 'prisma/migrations/20240101000000_init/migration.sql', `
CREATE TABLE "User" (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL
);
CREATE INDEX user_email_idx ON "User" (email);
`);
    const schema = readSchema(dir);
    assert.ok(schema.tables.length >= 1);
    assert.ok(schema.notes.some(n => n.includes('Merged') || n.includes('merged')));
  } finally {
    cleanup(dir);
  }
});

test('files: ordered migrations resolve renamed, moved, replaced and external tables', () => {
  const entries = new Map([
    ['migrations/002_changes.sql', [
      'ALTER TABLE current_items SET SCHEMA archive;',
      'CREATE TABLE active.current_items (id INT PRIMARY KEY);',
      'DROP TABLE items;',
      'CREATE TABLE items (id INT PRIMARY KEY);',
      'ALTER TABLE auth.users ENABLE ROW LEVEL SECURITY;',
      'CREATE VIEW summary AS SELECT id FROM archive.current_items;',
    ].join('\n')],
    ['migrations/001_init.sql', [
      'CREATE TABLE old_items (id INT PRIMARY KEY);',
      'ALTER TABLE old_items RENAME TO current_items;',
      'CREATE TABLE items (obsolete INT);',
      'CREATE POLICY read_users ON auth.users FOR SELECT USING (true);',
    ].join('\n')],
  ]);
  const schema = readSchema('.', { files: [...entries.keys()], readText: (file) => entries.get(file) });
  assert.deepEqual(schema.warnings, []);
  assert.deepEqual(schema.tables.map((t) => [t.id, t.columns.map((c) => c.name)]), [
    ['archive.current_items', ['id']], ['auth.users', []], ['active.current_items', ['id']],
    ['items', ['id']], ['summary', ['id']],
  ]);
  assert.equal(schema.tables[1].rls.enabled, true);
  assert.deepEqual(schema.tables[4].dependsOn, ['archive.current_items']);
  assert.deepEqual(schema.sources.map((s) => s.file), [...entries.keys()].reverse());
});

test('files: readSchema result has notes array', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'schema.sql', 'CREATE TABLE users (id INT);');
    const schema = readSchema(dir);
    assert.ok(Array.isArray(schema.notes));
  } finally {
    cleanup(dir);
  }
});

test('files: readSchema with drizzle schema', () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'src/db/schema.ts', `
import { pgTable, integer, text } from 'drizzle-orm/pg-core';
export const users = pgTable('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
});
`);
    const schema = readSchema(dir);
    assert.ok(schema.tables.length >= 1);
    const users = schema.tables.find(t => t.name === 'users');
    assert.ok(users);
  } finally {
    cleanup(dir);
  }
});
