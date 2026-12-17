//! Scheduled jobs: at the set time Goni gives the task to the agent, in a room or in its DM.
//! The task is not posted; the agent's reply appears, labelled with the job's title.

use std::time::Duration;

use goni_core::{Schedule, When};
use goni_store::ScheduleInput;
use serde::Deserialize;
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::error::CommandError;
use crate::events::{MessageChanged, RoomChanged, SchedulesChanged};
use crate::runner;
use crate::state::{AppState, with_store};

/// How often Goni looks for jobs whose time has come.
const TICK: Duration = Duration::from_secs(15);

/// What I fill in when scheduling a job.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleForm {
    pub agent_id: String,
    /// A room, or `None` for the agent's direct messages.
    pub room_id: Option<String>,
    pub title: String,
    pub task: String,
    pub when: When,
    pub enabled: bool,
}

impl From<ScheduleForm> for ScheduleInput {
    fn from(form: ScheduleForm) -> Self {
        Self {
            agent_id: form.agent_id,
            room_id: form.room_id,
            title: form.title,
            task: form.task,
            when: form.when,
            enabled: form.enabled,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn list_schedules(state: State<'_, AppState>) -> Result<Vec<Schedule>, CommandError> {
    with_store(&state.store, |s| s.list_schedules()).await
}

/// Schedules a job; the agent joins the job's room.
#[tauri::command]
#[specta::specta]
pub async fn create_schedule(state: State<'_, AppState>, schedule: ScheduleForm) -> Result<Schedule, CommandError> {
    with_store(&state.store, move |s| s.create_schedule(&schedule.into())).await
}

#[tauri::command]
#[specta::specta]
pub async fn update_schedule(
    state: State<'_, AppState>,
    id: String,
    schedule: ScheduleForm,
) -> Result<Schedule, CommandError> {
    with_store(&state.store, move |s| s.update_schedule(&id, &schedule.into())).await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_schedule(state: State<'_, AppState>, id: String) -> Result<(), CommandError> {
    with_store(&state.store, move |s| s.delete_schedule(&id)).await
}

/// Runs a job now. A repeating job still runs at its next time (that is always the first one
/// after now); a one-off job is then done.
#[tauri::command]
#[specta::specta]
pub async fn run_schedule_now(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Schedule, CommandError> {
    let job = with_store(&state.store, move |s| s.get_schedule(&id)).await?;
    Ok(run_job(&app, job).await)
}

/// Looks for due jobs every few seconds while Goni runs. Jobs missed while it was closed run
/// once, as soon as it opens.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tick(&app).await;
            tokio::time::sleep(TICK).await;
        }
    });
}

async fn tick(app: &AppHandle) {
    let state = app.state::<AppState>();
    let due = match with_store(&state.store, |s| s.due_schedules(goni_store::now_ms())).await {
        Ok(due) => due,
        Err(error) => {
            tracing::warn!("could not read scheduled jobs: {}", error.message);
            return;
        }
    };
    for job in due {
        run_job(app, job).await;
    }
}

/// Gives the job's task to its agent, in the job's room (inviting the agent if it left) or in
/// its DM. Nothing is posted for me: only the agent's reply appears, labelled with the title.
async fn run_job(app: &AppHandle, job: Schedule) -> Schedule {
    let state = app.state::<AppState>();
    let ran_at = goni_store::now_ms();
    let place = {
        let job = job.clone();
        with_store(&state.store, move |s| {
            s.get_agent(&job.agent_id)?;
            let mut chat = None;
            let (room, opened) = match &job.room_id {
                Some(room_id) => {
                    let room = s.get_room(room_id)?;
                    if room.archived_at.is_some() {
                        return Err(goni_store::StoreError::Conflict(format!(
                            "#{} is archived. Unarchive it to run this job.",
                            room.name
                        )));
                    }
                    let invited = !room.has_agent(&job.agent_id);
                    let room =
                        if invited { s.add_room_agents(room_id, std::slice::from_ref(&job.agent_id))? } else { room };
                    (room, invited)
                }
                None => {
                    let existed = s.list_rooms()?.iter().any(|r| r.dm_agent_id.as_deref() == Some(&job.agent_id));
                    let dm = s.open_dm(&job.agent_id)?;
                    if s.has_chats(&dm.id)? {
                        // Each run is a chat of its own.
                        chat = Some(s.start_job_chat(&dm.id, &job.id, &job.title, &job.task)?);
                    }
                    (dm, !existed)
                }
            };
            Ok((room, opened, chat))
        })
        .await
    };
    let error = match place {
        Ok((room, changed, chat)) => {
            if changed {
                // A new DM, or the agent invited back: the sidebar and header follow.
                let _ = RoomChanged(room.clone()).emit(app);
            }
            if let Some(message) = &chat {
                let _ = MessageChanged(message.clone()).emit(app);
            }
            let task =
                runner::JobTask { schedule_id: job.id.clone(), title: job.title.clone(), task: job.task.clone() };
            let conv = runner::Conv::new(&room.id, chat.as_ref().map(|m| m.id.as_str()));
            runner::start_job(app.clone(), job.agent_id.clone(), conv, task);
            None
        }
        Err(error) => {
            tracing::warn!("scheduled job {} could not start: {}", job.id, error.message);
            Some(error.message)
        }
    };
    let id = job.id.clone();
    let finished = with_store(&state.store, move |s| s.finish_schedule_run(&id, ran_at, error.as_deref())).await;
    let _ = SchedulesChanged.emit(app);
    finished.unwrap_or(job)
}
