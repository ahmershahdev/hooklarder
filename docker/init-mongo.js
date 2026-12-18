/* global db, process */
db.getSiblingDB('hooklarder').createUser({
  user: 'hooklarder',
  pwd: process.env.MONGO_APP_PASSWORD,
  roles: [{ role: 'readWrite', db: 'hooklarder' }],
});
