const { Pool, types } = require("pg");

// Return DATE columns as 'YYYY-MM-DD' strings instead of JS Date objects,
// so dates don't shift a day when serialized to JSON.
types.setTypeParser(1082, (v) => v);

const isProduction = process.env.DATABASE_URL;

const pool = new Pool(
  isProduction
    ? {
        connectionString: process.env.DATABASE_URL,
        ssl: {
          rejectUnauthorized: false,
        },
      }
    : {
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        database: process.env.DB_NAME,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
      }
);

pool.connect((err, client, release) => {
  if (err) {
    console.error("Database connection error:", err.message);
  } else {
    console.log("PostgreSQL Connected Successfully!");
    release();
  }
});

module.exports = pool;