const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const { dirname } = require('node:path');
const mongoose = require('mongoose');

function matches(record, filter) {
  return Object.entries(filter).every(([key, value]) => record[key] === value);
}

async function openLocal(file) {
  let data = { users: [], items: [] };
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let writes = Promise.resolve();
  function mutate(apply) {
    const result = writes.then(async () => {
      const next = structuredClone(data);
      const result = apply(next);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      await rename(file + '.tmp', file);
      data = next;
      return result;
    });
    writes = result.catch(() => {});
    return result;
  }
  function collection(name, uniqueKey) {
    return {
      find: async (filter = {}) => structuredClone(data[name].filter(row => matches(row, filter))),
      findOne: async filter => structuredClone(data[name].find(row => matches(row, filter))),
      insertOne: record => mutate(next => {
        if (next[name].some(row => row[uniqueKey] === record[uniqueKey])) {
          throw Object.assign(new Error('Duplicate record'), { code: 11000 });
        }
        next[name].push(record);
      }),
      updateOne: (filter, update, { upsert } = {}) => mutate(next => {
        const record = next[name].find(row => matches(row, filter));
        if (!record) {
          if (upsert) next[name].push(update.$setOnInsert);
          return { matchedCount: 0 };
        }
        Object.assign(record, update.$set);
        for (const [key, amount] of Object.entries(update.$inc || {})) record[key] += amount;
        return { matchedCount: 1 };
      })
    };
  }
  return { mode: 'local-file', users: collection('users', 'email'), items: collection('items', 'id'), close: async () => {} };
}

async function openMongo(uri) {
  const connection = mongoose.createConnection(uri, { serverSelectionTimeoutMS: 12000 });
  try {
    await connection.asPromise();
    const users = connection.db.collection('campusfind_users');
    const items = connection.db.collection('campusfind_items');
    await Promise.all([
      users.createIndex({ email: 1 }, { unique: true }),
      items.createIndex({ id: 1 }, { unique: true }),
      items.createIndex({ ownerId: 1 })
    ]);
    function collection(native) {
      return {
        find: (filter = {}, fields = {}) => native.find(filter, { projection: { _id: 0, ...fields } }).toArray(),
        findOne: filter => native.findOne(filter, { projection: { _id: 0 } }),
        insertOne: record => native.insertOne(record),
        updateOne: (filter, update, options) => native.updateOne(filter, update, options)
      };
    }
    return { mode: 'mongodb', users: collection(users), items: collection(items), close: () => connection.close() };
  } catch (error) {
    await connection.close().catch(() => {});
    throw error;
  }
}

module.exports = { openLocal, openMongo };
