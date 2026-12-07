CREATE VIRTUAL TABLE link_search USING fts5(title, host, url, description, summary, key_points, tags, tokenize="unicode61");
--> statement-breakpoint
CREATE VIEW link_search_source AS SELECT l.id AS rowid, l.title, l.host, l.url, coalesce(l.description, '') AS description,
       coalesce(e.summary, '') AS summary,
       coalesce((SELECT group_concat(value, ' ') FROM json_each(CASE WHEN json_valid(e.key_points) THEN e.key_points ELSE '[]' END)), '') AS key_points,
       coalesce((SELECT group_concat(t.name, ' ') FROM link_tags lt JOIN tags t ON t.id = lt.tag_id AND t.user_id = l.user_id WHERE lt.link_id = l.id), '') AS tags
FROM links l LEFT JOIN link_enrichments e ON e.link_id = l.id;
--> statement-breakpoint
INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source;
--> statement-breakpoint
CREATE TRIGGER link_search_links_insert AFTER INSERT ON links BEGIN DELETE FROM link_search WHERE rowid = NEW.id; INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid = NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_links_update AFTER UPDATE ON links BEGIN DELETE FROM link_search WHERE rowid = NEW.id; INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid = NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_links_delete AFTER DELETE ON links BEGIN DELETE FROM link_search WHERE rowid = OLD.id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_link_enrichments_insert AFTER INSERT ON link_enrichments BEGIN DELETE FROM link_search WHERE rowid = NEW.link_id; INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid = NEW.link_id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_link_enrichments_update AFTER UPDATE ON link_enrichments BEGIN DELETE FROM link_search WHERE rowid = NEW.link_id; INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid = NEW.link_id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_link_enrichments_delete AFTER DELETE ON link_enrichments BEGIN DELETE FROM link_search WHERE rowid = OLD.link_id; INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid = OLD.link_id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_link_tags_insert AFTER INSERT ON link_tags BEGIN DELETE FROM link_search WHERE rowid = NEW.link_id; INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid = NEW.link_id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_link_tags_update AFTER UPDATE ON link_tags BEGIN DELETE FROM link_search WHERE rowid = NEW.link_id; INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid = NEW.link_id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_link_tags_delete AFTER DELETE ON link_tags BEGIN DELETE FROM link_search WHERE rowid = OLD.link_id; INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid = OLD.link_id; END;
--> statement-breakpoint
CREATE TRIGGER link_search_tags_update AFTER UPDATE ON tags BEGIN DELETE FROM link_search WHERE rowid IN (SELECT link_id FROM link_tags WHERE tag_id = NEW.id); INSERT INTO link_search(rowid, title, host, url, description, summary, key_points, tags) SELECT * FROM link_search_source WHERE rowid IN (SELECT link_id FROM link_tags WHERE tag_id = NEW.id); END;
