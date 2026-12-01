import mysql from 'mysql2/promise';
import type { PoolConnection } from 'mysql2/promise';
import type { Config } from '../config.js';
export function createDatabase(config: Config) {
  const pool = mysql.createPool({
    host: config.MYSQL_HOST,
    port: config.MYSQL_PORT,
    database: config.MYSQL_DATABASE,
    user: config.MYSQL_USER,
    password: config.MYSQL_PASSWORD,
    connectionLimit: config.MYSQL_POOL_SIZE,
    charset: 'utf8mb4',
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
    connectTimeout: 3000,
  });
  async function connection() {
    const conn = await pool.getConnection();
    try {
      await conn.query("SET time_zone = '+00:00'");
      return conn;
    } catch (err) {
      conn.release();
      throw err;
    }
  }
  return {
    pool,
    connection,
    async ping() {
      const conn = await connection();
      try {
        await conn.query('SELECT 1');
      } finally {
        conn.release();
      }
    },
    async transaction<T>(run: (conn: PoolConnection) => Promise<T>): Promise<T> {
      const conn = await connection();
      try {
        await conn.beginTransaction();
        const value = await run(conn);
        await conn.commit();
        return value;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },
    close: () => pool.end(),
  };
}
export type Database = ReturnType<typeof createDatabase>;
