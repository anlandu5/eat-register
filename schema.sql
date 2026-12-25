CREATE TABLE IF NOT EXISTS meals (
  id INTEGER PRIMARY KEY,
  nickname TEXT NOT NULL,
  wechat TEXT NOT NULL,
  meal_date TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (typeof(quantity)='integer' AND quantity BETWEEN 1 AND 9999),
  request_id TEXT NOT NULL UNIQUE,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX IF NOT EXISTS by_meal_date ON meals(meal_date,id);

CREATE TABLE IF NOT EXISTS crop_limits (
  crop TEXT PRIMARY KEY,
  opens_at INTEGER,
  capacity INTEGER NOT NULL CHECK(typeof(capacity)='integer' AND capacity BETWEEN 0 AND 9999)
);
CREATE TABLE IF NOT EXISTS crop_meals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  crop TEXT NOT NULL,
  crop_number INTEGER NOT NULL,
  owner_hash TEXT NOT NULL UNIQUE,
  revision INTEGER NOT NULL DEFAULT 1,
  nickname TEXT NOT NULL,
  wechat TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(typeof(quantity)='integer' AND quantity BETWEEN 1 AND 9999),
  request_id TEXT NOT NULL UNIQUE,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now','+8 hours'))
);
CREATE INDEX IF NOT EXISTS by_crop_order ON crop_meals(crop,id);
CREATE TABLE IF NOT EXISTS crop_queue (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  meal INTEGER NOT NULL,
  quantity INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS queue_order ON crop_queue(meal,seq);

-- Each trigger runs inside its parent write. Extra portions join at the back.
CREATE TRIGGER IF NOT EXISTS queue_add AFTER INSERT ON crop_meals BEGIN
  INSERT INTO crop_queue(meal,quantity) VALUES(NEW.id,NEW.quantity);
END;
CREATE TRIGGER IF NOT EXISTS queue_remove AFTER DELETE ON crop_meals BEGIN
  DELETE FROM crop_queue WHERE meal=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS queue_move AFTER UPDATE ON crop_meals WHEN NEW.crop<>OLD.crop BEGIN
  DELETE FROM crop_queue WHERE meal=OLD.id;
  INSERT INTO crop_queue(meal,quantity) VALUES(NEW.id,NEW.quantity);
END;
CREATE TRIGGER IF NOT EXISTS queue_more AFTER UPDATE ON crop_meals WHEN NEW.crop=OLD.crop AND NEW.quantity>OLD.quantity BEGIN
  INSERT INTO crop_queue(meal,quantity) VALUES(NEW.id,NEW.quantity-OLD.quantity);
END;
CREATE TRIGGER IF NOT EXISTS queue_less AFTER UPDATE ON crop_meals WHEN NEW.crop=OLD.crop AND NEW.quantity<OLD.quantity BEGIN
  UPDATE crop_queue SET quantity=MIN(quantity,MAX(0,NEW.quantity-COALESCE((SELECT SUM(q.quantity) FROM crop_queue AS q WHERE q.meal=OLD.id AND q.seq<crop_queue.seq),0))) WHERE meal=OLD.id;
  DELETE FROM crop_queue WHERE meal=OLD.id AND quantity=0;
END;

CREATE TABLE IF NOT EXISTS crop_prices (
  crop TEXT PRIMARY KEY,
  price_cents INTEGER NOT NULL CHECK(typeof(price_cents)='integer' AND price_cents BETWEEN 0 AND 99999999)
);
