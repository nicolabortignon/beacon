//! The scratch database: the guard against using any other, the organisation the scenarios act
//! in, the credentials the tool adds (and removes), and what Postgres says during a run.

use std::collections::HashMap;

use anyhow::{Context, bail};
use argon2::password_hash::PasswordHasher;
use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::http::AGENT;

/// Databases the tool may write to without being told their name.
pub const SCRATCH_PREFIX: &str = "beacon_load";
/// Sample people's addresses, on a reserved domain nobody real can have (RFC 2606).
const SAMPLE_EMAILS: &str = "%@sample.invalid";

/// Whether the tool may write to the database `name`: a scratch database, or the one named.
pub fn allowed(name: &str, allow: Option<&str>) -> bool {
    name.starts_with(SCRATCH_PREFIX) || allow == Some(name)
}

/// A session token as the server makes them, and the SHA-256 it stores: 32 random bytes from the
/// operating system, base64url without padding.
pub fn new_token() -> (String, [u8; 32]) {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the operating system's random bytes");
    (URL_SAFE_NO_PAD.encode(bytes), Sha256::digest(bytes).into())
}

/// An argon2id hash of `password` with the server's parameters (m=19,456 KiB, t=2, p=1), so a
/// sign-in costs what a real one does.
pub fn password_hash(password: &str) -> anyhow::Result<String> {
    let params = Params::new(19_456, 2, 1, None).expect("valid argon2 parameters");
    let hash = Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password(password.as_bytes())
        .map_err(|error| anyhow::anyhow!("can't hash: {error}"))?;
    Ok(hash.to_string())
}

#[derive(Debug, Clone)]
pub struct Person {
    pub id: Uuid,
    pub email: String,
    pub name: String,
}

#[derive(Debug, Clone)]
pub struct Group {
    pub id: Uuid,
    pub name: String,
    pub members_may_post: bool,
    pub is_company: bool,
    /// Open: everyone may read its posts, and so receives its events.
    pub open: bool,
}

/// The organisation the scenarios act in.
#[derive(Debug, Default)]
pub struct Org {
    pub owner: Option<Person>,
    /// Active sample people, in ID order.
    pub people: Vec<Person>,
    pub groups: Vec<Group>,
    pub members: HashMap<Uuid, Vec<Uuid>>,
    pub groups_of: HashMap<Uuid, Vec<Uuid>>,
    pub conversation_members: HashMap<Uuid, Vec<Uuid>>,
    pub conversations_of: HashMap<Uuid, Vec<Uuid>>,
}

impl Org {
    pub fn company(&self) -> Option<&Group> {
        self.groups.iter().find(|g| g.is_company)
    }

    pub fn group_named(&self, name: &str) -> Option<&Group> {
        self.groups.iter().find(|g| g.name == name)
    }
}

pub struct Scratch {
    pool: PgPool,
    pub name: String,
}

impl Scratch {
    /// Connects to `url`, refusing any database but a scratch one (or the one `allow` names).
    pub async fn connect(url: &str, allow: Option<&str>) -> anyhow::Result<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(4)
            .connect(url)
            .await
            .context("can't connect to the database")?;
        let name: String = sqlx::query_scalar("select current_database()")
            .fetch_one(&pool)
            .await?;
        if !allowed(&name, allow) {
            bail!(
                "refusing to write to the database {name:?}: the load test adds sessions and \
                 passwords to the database it's given, so it only uses databases whose names start \
                 with {SCRATCH_PREFIX:?}, or the one named with --allow-database"
            );
        }
        Ok(Self { pool, name })
    }

    /// The earliest owner, if the instance is set up.
    pub async fn org_owner(&self) -> anyhow::Result<Option<Uuid>> {
        Ok(sqlx::query_scalar(
            "select id from users where org_role = 'owner' and status = 'active' \
             order by created_at, id limit 1",
        )
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn org(&self) -> anyhow::Result<Org> {
        let mut org = Org::default();
        let rows = sqlx::query(
            "select id, email::text as email, display_name, email like '%@sample.invalid' as is_sample, \
                 org_role from users \
             where status = 'active' and (is_sample or email like '%@sample.invalid' \
                 or org_role = 'owner') \
             order by created_at, id",
        )
        .fetch_all(&self.pool)
        .await?;
        for row in rows {
            let person = Person {
                id: row.get("id"),
                email: row.get("email"),
                name: row.get("display_name"),
            };
            if row.get::<bool, _>("is_sample") {
                org.people.push(person);
            } else if org.owner.is_none() && row.get::<String, _>("org_role") == "owner" {
                org.owner = Some(person);
            }
        }
        org.people.sort_by_key(|p| p.id);
        let groups = sqlx::query(
            "select id, name, posting = 'members' as members_may_post, is_company, \
                 privacy = 'open' as open \
             from groups where archived_at is null and deleted_at is null",
        )
        .fetch_all(&self.pool)
        .await?;
        org.groups = groups
            .into_iter()
            .map(|row| Group {
                id: row.get("id"),
                name: row.get("name"),
                members_may_post: row.get("members_may_post"),
                is_company: row.get("is_company"),
                open: row.get("open"),
            })
            .collect();
        let members: Vec<(Uuid, Uuid)> = sqlx::query_as(
            "select group_id, user_id from group_members order by group_id, user_id",
        )
        .fetch_all(&self.pool)
        .await?;
        for (group, user) in members {
            org.members.entry(group).or_default().push(user);
            org.groups_of.entry(user).or_default().push(group);
        }
        let talkers: Vec<(Uuid, Uuid)> = sqlx::query_as(
            "select conversation_id, user_id from conversation_members \
             order by conversation_id, user_id",
        )
        .fetch_all(&self.pool)
        .await?;
        for (conversation, user) in talkers {
            org.conversation_members
                .entry(conversation)
                .or_default()
                .push(user);
            org.conversations_of
                .entry(user)
                .or_default()
                .push(conversation);
        }
        if org.people.is_empty() {
            bail!("there are no sample people: add sample data first (`load setup`)");
        }
        Ok(org)
    }

    /// Starts a mobile session for each of `users`, as if they'd signed in yesterday, and returns
    /// their bearer tokens in the same order. Only the hashes are stored, as the server does.
    pub async fn sessions(&self, users: &[Uuid]) -> anyhow::Result<Vec<String>> {
        let mut tokens = Vec::with_capacity(users.len());
        let mut ids = Vec::with_capacity(users.len());
        let mut hashes = Vec::with_capacity(users.len());
        for _ in users {
            let (token, hash) = new_token();
            tokens.push(token);
            hashes.push(hash.to_vec());
            ids.push(Uuid::now_v7());
        }
        for ((ids, users), hashes) in ids
            .chunks(1000)
            .zip(users.chunks(1000))
            .zip(hashes.chunks(1000))
        {
            sqlx::query(
                "insert into sessions \
                     (id, user_id, token_hash, client, user_agent, created_at, last_seen_at, expires_at) \
                 select id, user_id, token_hash, 'mobile', $4, now() - interval '1 day', \
                     now() - interval '12 hours', now() + interval '30 days' \
                 from unnest($1::uuid[], $2::uuid[], $3::bytea[]) as s (id, user_id, token_hash)",
            )
            .bind(ids)
            .bind(users)
            .bind(hashes)
            .bind(AGENT)
            .execute(&self.pool)
            .await?;
        }
        Ok(tokens)
    }

    /// Gives each of `users` (sample people, who have none) the password hashed as `hash`.
    pub async fn passwords(&self, users: &[Uuid], hash: &str) -> anyhow::Result<()> {
        sqlx::query(
            "insert into password_credentials (user_id, password_hash) \
             select u.id, $2 from users u where u.id = any($1) and u.email like '%@sample.invalid' \
             on conflict (user_id) do update set password_hash = excluded.password_hash",
        )
        .bind(users)
        .bind(hash)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Makes the sample people real for the run: the server refuses sample people's sessions
    /// (`not u.is_sample`), leaves them out of announcement audiences and some notifications, and
    /// won't let them write, all rightly for made-up people. A real organisation of 3,000 is what
    /// the test is about. [`Scratch::clean_up`] makes them sample people again; their addresses
    /// (`@sample.invalid`, reserved) say who they are. Returns how many.
    pub async fn make_sample_people_real(&self) -> anyhow::Result<u64> {
        Ok(
            sqlx::query("update users set is_sample = false where is_sample and email like $1")
                .bind(SAMPLE_EMAILS)
                .execute(&self.pool)
                .await?
                .rows_affected(),
        )
    }

    /// Removes what the tool added: its sessions (made directly or by signing in with its user
    /// agent) and sample people's passwords, and makes sample people sample people again. Returns
    /// how many sessions and passwords.
    /// All in one transaction, so a failure part-way leaves everything as the run left it, to
    /// clean up again, rather than half put back.
    pub async fn clean_up(&self) -> anyhow::Result<(u64, u64)> {
        let mut tx = self.pool.begin().await?;
        let sessions = sqlx::query("delete from sessions where user_agent = $1")
            .bind(AGENT)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        let passwords = sqlx::query(
            "delete from password_credentials p using users u \
             where u.id = p.user_id and u.email like $1",
        )
        .bind(SAMPLE_EMAILS)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        sqlx::query("update users set is_sample = true where not is_sample and email like $1")
            .bind(SAMPLE_EMAILS)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok((sessions, passwords))
    }

    /// What the server's connections are doing now.
    pub async fn activity(&self) -> anyhow::Result<Activity> {
        let row = sqlx::query(
            "select \
                 count(*) filter (where application_name = 'beacon-server') as total, \
                 count(*) filter (where application_name = 'beacon-server' and state = 'active') \
                     as active, \
                 count(*) filter (where application_name = 'beacon-server' \
                     and state like 'idle in transaction%') as idle_in_transaction, \
                 count(*) filter (where wait_event_type = 'Lock') as waiting_on_locks, \
                 coalesce(max(extract(epoch from now() - query_start)) filter (where \
                     application_name = 'beacon-server' and state = 'active' \
                     and query not ilike 'listen%'), 0)::float8 as longest \
             from pg_stat_activity where datname = current_database()",
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(Activity {
            total: row.get("total"),
            active: row.get("active"),
            idle_in_transaction: row.get("idle_in_transaction"),
            waiting_on_locks: row.get("waiting_on_locks"),
            longest_query_s: row.get("longest"),
        })
    }

    /// The statements waiting on a lock now: what's waiting, on what kind of lock, behind what.
    pub async fn lock_waits(&self) -> anyhow::Result<Vec<(String, String, String)>> {
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "select coalesce(w.wait_event, '?'), \
                 left(regexp_replace(w.query, '\\s+', ' ', 'g'), 110), \
                 coalesce(left(regexp_replace(b.query, '\\s+', ' ', 'g'), 110), '?') \
             from pg_stat_activity w \
             left join lateral (select query from pg_stat_activity \
                 where pid = any(pg_blocking_pids(w.pid)) limit 1) b on true \
             where w.datname = current_database() and w.wait_event_type = 'Lock'",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    /// The server's connections idle inside a transaction now, by the last statement they ran:
    /// each is a request holding a connection while it does something else.
    pub async fn idle_in_transaction(&self) -> anyhow::Result<Vec<String>> {
        Ok(sqlx::query_scalar(
            "select left(regexp_replace(query, '\\s+', ' ', 'g'), 110) from pg_stat_activity \
             where datname = current_database() and application_name = 'beacon-server' \
                 and state like 'idle in transaction%'",
        )
        .fetch_all(&self.pool)
        .await?)
    }

    /// Cumulative counters of this database.
    pub async fn counters(&self) -> anyhow::Result<Counters> {
        let row = sqlx::query(
            "select xact_commit, xact_rollback, blks_read, blks_hit, tup_returned, tup_fetched, \
                 tup_inserted, tup_updated, tup_deleted, deadlocks, \
                 coalesce(active_time, 0)::float8 as active_time \
             from pg_stat_database where datname = current_database()",
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(Counters {
            commits: row.get("xact_commit"),
            rollbacks: row.get("xact_rollback"),
            blocks_read: row.get("blks_read"),
            blocks_hit: row.get("blks_hit"),
            rows_returned: row.get("tup_returned"),
            rows_fetched: row.get("tup_fetched"),
            rows_inserted: row.get("tup_inserted"),
            rows_updated: row.get("tup_updated"),
            rows_deleted: row.get("tup_deleted"),
            deadlocks: row.get("deadlocks"),
            active_ms: row.get("active_time"),
        })
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Activity {
    pub total: i64,
    pub active: i64,
    pub idle_in_transaction: i64,
    pub waiting_on_locks: i64,
    pub longest_query_s: f64,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Counters {
    pub commits: i64,
    pub rollbacks: i64,
    pub blocks_read: i64,
    pub blocks_hit: i64,
    pub rows_returned: i64,
    pub rows_fetched: i64,
    pub rows_inserted: i64,
    pub rows_updated: i64,
    pub rows_deleted: i64,
    pub deadlocks: i64,
    /// Milliseconds spent running statements (`pg_stat_database.active_time`).
    pub active_ms: f64,
}

impl Counters {
    /// What changed between `self` (earlier) and `later`.
    pub fn delta(&self, later: &Self) -> Self {
        Self {
            commits: later.commits - self.commits,
            rollbacks: later.rollbacks - self.rollbacks,
            blocks_read: later.blocks_read - self.blocks_read,
            blocks_hit: later.blocks_hit - self.blocks_hit,
            rows_returned: later.rows_returned - self.rows_returned,
            rows_fetched: later.rows_fetched - self.rows_fetched,
            rows_inserted: later.rows_inserted - self.rows_inserted,
            rows_updated: later.rows_updated - self.rows_updated,
            rows_deleted: later.rows_deleted - self.rows_deleted,
            deadlocks: later.deadlocks - self.deadlocks,
            active_ms: later.active_ms - self.active_ms,
        }
    }

    pub fn to_json(self) -> Value {
        json!({
            "commits": self.commits,
            "rollbacks": self.rollbacks,
            "blocksRead": self.blocks_read,
            "blocksHit": self.blocks_hit,
            "rowsReturned": self.rows_returned,
            "rowsFetched": self.rows_fetched,
            "rowsInserted": self.rows_inserted,
            "rowsUpdated": self.rows_updated,
            "rowsDeleted": self.rows_deleted,
            "deadlocks": self.deadlocks,
            "activeMs": self.active_ms.round(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Scratch {
        /// A test database, which the name guard would refuse.
        fn for_tests(pool: PgPool) -> Self {
            Self {
                pool,
                name: "test".to_owned(),
            }
        }
    }

    async fn count(pool: &PgPool, sql: &'static str) -> i64 {
        sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
    }

    #[sqlx::test(migrations = "../server/migrations")]
    #[cfg_attr(not(db_tests), ignore = "needs Postgres: set DATABASE_URL")]
    async fn cleaning_up_puts_everything_back_or_nothing(pool: PgPool) {
        // What a run leaves: a sample person made real, with a session and a password.
        let person: Uuid = sqlx::query_scalar(
            "insert into users (email, display_name, org_role, is_sample) \
             values ('ada@sample.invalid', 'Ada', 'member', false) returning id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let (_, hash) = new_token();
        sqlx::query(
            "insert into sessions (user_id, token_hash, client, user_agent, expires_at) \
             values ($1, $2, 'mobile', $3, now() + interval '1 day')",
        )
        .bind(person)
        .bind(&hash[..])
        .bind(AGENT)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("insert into password_credentials (user_id, password_hash) values ($1, 'x')")
            .bind(person)
            .execute(&pool)
            .await
            .unwrap();
        // Putting sample people back fails after the sessions and passwords have gone (a trigger
        // here; a dropped connection in life).
        sqlx::raw_sql(
            "create function refuse() returns trigger language plpgsql as \
                 $$ begin raise exception 'refused'; end $$; \
             create trigger refuse before update on users \
                 for each row execute function refuse();",
        )
        .execute(&pool)
        .await
        .unwrap();
        let scratch = Scratch::for_tests(pool.clone());

        assert!(scratch.clean_up().await.is_err());
        assert_eq!(count(&pool, "select count(*) from sessions").await, 1);
        assert_eq!(
            count(&pool, "select count(*) from password_credentials").await,
            1
        );
        assert_eq!(
            count(&pool, "select count(*) from users where is_sample").await,
            0
        );

        sqlx::query("drop trigger refuse on users")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(scratch.clean_up().await.unwrap(), (1, 1));
        assert_eq!(count(&pool, "select count(*) from sessions").await, 0);
        assert_eq!(
            count(&pool, "select count(*) from password_credentials").await,
            0
        );
        assert_eq!(
            count(&pool, "select count(*) from users where is_sample").await,
            1
        );
    }

    #[test]
    fn only_scratch_databases_or_the_one_named_are_allowed() {
        assert!(allowed("beacon_load", None));
        assert!(allowed("beacon_load_2", None));
        assert!(!allowed("beacon", None));
        assert!(!allowed("beacon_test_123", None));
        assert!(allowed("beacon", Some("beacon")));
        assert!(!allowed("beacon", Some("other")));
    }

    #[test]
    fn tokens_are_shaped_and_hashed_as_the_servers() {
        let (token, hash) = new_token();
        // The server's `hash_token`: 43 characters of base64url, SHA-256 of the decoded bytes.
        assert_eq!(token.len(), 43);
        let bytes = URL_SAFE_NO_PAD.decode(&token).unwrap();
        assert_eq!(bytes.len(), 32);
        assert_eq!(<[u8; 32]>::from(Sha256::digest(&bytes)), hash);
        assert_ne!(new_token().0, token);
    }

    #[test]
    fn password_hashes_use_the_servers_parameters() {
        let hash = password_hash("correct horse battery staple").unwrap();
        assert!(
            hash.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"),
            "{hash}"
        );
    }
}
