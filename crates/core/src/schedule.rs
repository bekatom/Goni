//! Scheduled jobs: a task an agent does at a set time, once or repeating, in a room or in its DM.

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Weekday};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{TimestampMs, ValidationError};

/// Longest task, in characters: room for a detailed brief (about 8,000 words). Agents take far
/// longer prompts; this only keeps a pasted file from going in by mistake.
pub const SCHEDULE_TASK_MAX: usize = 50_000;
/// Longest job title, in characters.
pub const SCHEDULE_TITLE_MAX: usize = 80;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Repeat {
    /// On one date.
    Once,
    Daily,
    /// Monday to Friday.
    Weekdays,
    /// On one day of the week.
    Weekly,
}

impl Repeat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Once => "once",
            Self::Daily => "daily",
            Self::Weekdays => "weekdays",
            Self::Weekly => "weekly",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "once" => Some(Self::Once),
            "daily" => Some(Self::Daily),
            "weekdays" => Some(Self::Weekdays),
            "weekly" => Some(Self::Weekly),
            _ => None,
        }
    }
}

/// When a job runs, in my local time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct When {
    pub repeat: Repeat,
    /// Time of day, `HH:MM` (24-hour).
    pub time: String,
    /// The date of a one-off job, `YYYY-MM-DD`.
    pub date: Option<String>,
    /// The day of a weekly job: 0 is Monday, 6 is Sunday.
    pub weekday: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    pub id: String,
    pub agent_id: String,
    /// Where the agent works: a room, or its DM when `None`.
    pub room_id: Option<String>,
    /// A short name for the job, shown on the agent's reply.
    pub title: String,
    /// What the agent is to do; given to it when the job runs, not posted.
    pub task: String,
    pub when: When,
    pub enabled: bool,
    /// The next run, or `None` once a one-off job has run (or is turned off).
    #[specta(type = Option<specta_typescript::Number>)]
    pub next_run_at: Option<TimestampMs>,
    #[specta(type = Option<specta_typescript::Number>)]
    pub last_run_at: Option<TimestampMs>,
    /// Why the last run could not start, if it could not.
    pub last_error: Option<String>,
    #[specta(type = specta_typescript::Number)]
    pub created_at: TimestampMs,
}

pub fn schedule_title(value: &str) -> Result<String, ValidationError> {
    let title = value.trim();
    if title.is_empty() {
        return Err(ValidationError::Empty { field: "Title" });
    }
    if title.chars().count() > SCHEDULE_TITLE_MAX {
        return Err(ValidationError::TooLong { field: "Title", max: SCHEDULE_TITLE_MAX });
    }
    Ok(title.to_owned())
}

pub fn schedule_task(value: &str) -> Result<String, ValidationError> {
    let task = value.trim();
    if task.is_empty() {
        return Err(ValidationError::Empty { field: "Task" });
    }
    if task.chars().count() > SCHEDULE_TASK_MAX {
        return Err(ValidationError::TooLong { field: "Task", max: SCHEDULE_TASK_MAX });
    }
    Ok(task.to_owned())
}

fn parse_time(value: &str) -> Result<NaiveTime, ValidationError> {
    NaiveTime::parse_from_str(value.trim(), "%H:%M")
        .map_err(|_| ValidationError::Format { field: "Time", reason: "must be HH:MM" })
}

fn parse_date(value: Option<&str>) -> Result<NaiveDate, ValidationError> {
    let value = value.map(str::trim).filter(|v| !v.is_empty()).ok_or(ValidationError::Empty { field: "Date" })?;
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| ValidationError::Format { field: "Date", reason: "must be YYYY-MM-DD" })
}

fn weekday(index: u8) -> Option<Weekday> {
    match index {
        0 => Some(Weekday::Mon),
        1 => Some(Weekday::Tue),
        2 => Some(Weekday::Wed),
        3 => Some(Weekday::Thu),
        4 => Some(Weekday::Fri),
        5 => Some(Weekday::Sat),
        6 => Some(Weekday::Sun),
        _ => None,
    }
}

/// Checks a `When` and returns it tidied: only the fields its repeat uses are kept.
pub fn schedule_when(when: &When) -> Result<When, ValidationError> {
    let time = parse_time(&when.time)?;
    let mut clean = When { repeat: when.repeat, time: time.format("%H:%M").to_string(), date: None, weekday: None };
    match when.repeat {
        Repeat::Once => clean.date = Some(parse_date(when.date.as_deref())?.format("%Y-%m-%d").to_string()),
        Repeat::Weekly => {
            let day = when.weekday.ok_or(ValidationError::Empty { field: "Day" })?;
            weekday(day).ok_or(ValidationError::Format { field: "Day", reason: "must be Monday to Sunday" })?;
            clean.weekday = Some(day);
        }
        Repeat::Daily | Repeat::Weekdays => {}
    }
    Ok(clean)
}

/// A local date and time as an instant. A time skipped by a daylight-saving change runs an
/// hour later; a time that happens twice runs the first time.
fn resolve<Tz: TimeZone>(tz: &Tz, at: NaiveDateTime) -> Option<DateTime<Tz>> {
    tz.from_local_datetime(&at).earliest().or_else(|| tz.from_local_datetime(&(at + Duration::hours(1))).earliest())
}

/// The first time strictly after `after` that the job runs, or `None` when a one-off job's
/// time has passed (or `when` is not valid).
pub fn next_run<Tz: TimeZone>(when: &When, after: &DateTime<Tz>) -> Option<DateTime<Tz>> {
    let tz = after.timezone();
    let time = parse_time(&when.time).ok()?;
    if when.repeat == Repeat::Once {
        let at = resolve(&tz, parse_date(when.date.as_deref()).ok()?.and_time(time))?;
        return (at > *after).then_some(at);
    }
    let today = after.naive_local().date();
    // Eight days always reach the next matching day, weekly jobs included.
    (0..=8).find_map(|offset| {
        let day = today.checked_add_signed(Duration::days(offset))?;
        let runs = match when.repeat {
            Repeat::Daily => true,
            Repeat::Weekdays => !matches!(day.weekday(), Weekday::Sat | Weekday::Sun),
            Repeat::Weekly => when.weekday.and_then(weekday) == Some(day.weekday()),
            Repeat::Once => false,
        };
        let at = resolve(&tz, day.and_time(time))?;
        (runs && at > *after).then_some(at)
    })
}

/// `next_run` in my local time zone, as milliseconds since the epoch.
pub fn next_run_ms(when: &When, after: TimestampMs) -> Option<TimestampMs> {
    let after = chrono::Local.timestamp_millis_opt(after).single()?;
    next_run(when, &after).map(|at| at.timestamp_millis())
}

#[cfg(test)]
mod tests {
    use chrono::FixedOffset;

    use super::*;

    fn when(repeat: Repeat, time: &str) -> When {
        When { repeat, time: time.into(), date: None, weekday: None }
    }

    fn at(s: &str) -> DateTime<FixedOffset> {
        DateTime::parse_from_rfc3339(s).unwrap()
    }

    #[test]
    fn daily_runs_later_today_or_tomorrow() {
        let daily = when(Repeat::Daily, "09:00");
        assert_eq!(next_run(&daily, &at("2026-12-09T08:00:00+04:00")), Some(at("2026-12-09T09:00:00+04:00")));
        assert_eq!(next_run(&daily, &at("2026-12-09T09:00:00+04:00")), Some(at("2026-12-10T09:00:00+04:00")));
    }

    #[test]
    fn weekdays_skip_the_weekend() {
        // 2026-12-11 is a Friday.
        let weekdays = when(Repeat::Weekdays, "09:00");
        assert_eq!(next_run(&weekdays, &at("2026-12-11T10:00:00+00:00")), Some(at("2026-12-14T09:00:00+00:00")));
    }

    #[test]
    fn weekly_runs_on_its_day() {
        let weekly = When { weekday: Some(2), ..when(Repeat::Weekly, "18:30") }; // Wednesday
        // From a Wednesday after the time: next Wednesday.
        assert_eq!(next_run(&weekly, &at("2026-12-09T19:00:00+00:00")), Some(at("2026-12-16T18:30:00+00:00")));
        assert_eq!(next_run(&weekly, &at("2026-12-07T00:00:00+00:00")), Some(at("2026-12-09T18:30:00+00:00")));
    }

    #[test]
    fn once_runs_only_in_the_future() {
        let once = When { date: Some("2026-12-24".into()), ..when(Repeat::Once, "07:15") };
        assert_eq!(next_run(&once, &at("2026-12-09T00:00:00+00:00")), Some(at("2026-12-24T07:15:00+00:00")));
        assert_eq!(next_run(&once, &at("2026-12-24T07:15:00+00:00")), None);
    }

    #[test]
    fn when_is_checked_and_tidied() {
        let messy =
            When { repeat: Repeat::Daily, time: " 7:05 ".into(), date: Some("2026-01-01".into()), weekday: Some(3) };
        assert_eq!(schedule_when(&messy).unwrap(), when(Repeat::Daily, "07:05"));
        assert!(schedule_when(&when(Repeat::Daily, "25:00")).is_err());
        assert!(schedule_when(&when(Repeat::Once, "09:00")).is_err());
        assert!(schedule_when(&When { weekday: Some(7), ..when(Repeat::Weekly, "09:00") }).is_err());
        assert!(schedule_task("  ").is_err());
        assert!(schedule_task(&"x".repeat(SCHEDULE_TASK_MAX)).is_ok());
        assert!(schedule_task(&"x".repeat(SCHEDULE_TASK_MAX + 1)).is_err());
        assert_eq!(schedule_title(" PR review ").unwrap(), "PR review");
        assert!(schedule_title("").is_err() && schedule_title(&"x".repeat(81)).is_err());
    }

    #[test]
    fn local_time_works() {
        let now = 1_765_000_000_000;
        let next = next_run_ms(&when(Repeat::Daily, "12:00"), now).unwrap();
        assert!(next > now && next <= now + 24 * 60 * 60 * 1000);
    }
}
