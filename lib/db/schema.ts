import { bigint, doublePrecision, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core'

export const config = pgTable('config', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

export const teams = pgTable('teams', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
})

export const scores = pgTable('scores', {
  team: integer('team').notNull(),
  game: integer('game').notNull(),
  score: doublePrecision('score').notNull(),
  detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
  by: text('by'),
  at: bigint('at', { mode: 'number' }),
}, (table) => [primaryKey({ columns: [table.team, table.game] })])

export const coordinators = pgTable('coordinators', {
  name: text('name').primaryKey(),
  pinHash: text('pin_hash').notNull().default(''),
})

export const coordinatorTeams = pgTable('coordinator_teams', {
  coordinator: text('coordinator').notNull().references(() => coordinators.name, { onDelete: 'cascade' }),
  teamId: integer('team_id').notNull(),
}, (table) => [primaryKey({ columns: [table.coordinator, table.teamId] })])
