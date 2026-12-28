use crate::{
    calendar::{self, Event},
    export,
    library::{self, Document, Edit, Hit, Library, Meeting, Row, clock},
    media::{self, Capture},
    processing,
};
use anyhow::Result;
use gpui::{Context, prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Sizable, Theme, ThemeMode,
    button::{Button, ButtonVariants},
    h_flex,
    input::{Input, InputEvent, InputState},
    v_flex,
};
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

const LANGUAGES: [&str; 27] = [
    "en", "bg", "hr", "cs", "da", "nl", "et", "fi", "fr", "de", "el", "hu", "it", "lv", "lt", "pl",
    "pt", "ro", "ru", "sk", "sl", "es", "sv", "uk", "ja", "zh-Hans", "ko",
];

pub struct Workspace {
    lib: Library,
    meetings: Arc<Vec<Meeting>>,
    hits: Vec<Hit>,
    selected: Option<usize>,
    doc: Arc<Document>,
    transcript: bool,
    rows: ListState,
    sidebar: ListState,
    search: Entity<InputState>,
    editor: Entity<InputState>,
    question: Entity<InputState>,
    revision: Arc<AtomicUsize>,
    edit: Option<Edit>,
    busy: bool,
    status: String,
    answer: String,
    ask_all: bool,
    settings: bool,
    screen: bool,
    system: bool,
    language: &'static str,
    events: Vec<Event>,
    choice: Option<usize>,
    recording: Option<Capture>,
    stopping: bool,
}

fn button(label: &'static str) -> Button {
    Button::new(label).label(label).small()
}

impl Workspace {
    pub fn new(lib: Library, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search =
            cx.new(|cx| InputState::new(window, cx).placeholder("Search meetings and text"));
        let editor = cx.new(|cx| InputState::new(window, cx).auto_grow(2, 6));
        let question = cx.new(|cx| InputState::new(window, cx).placeholder("Ask a question"));
        cx.subscribe(&search, |s, _, event, cx| {
            if matches!(event, InputEvent::Change) {
                s.filter(cx)
            }
        })
        .detach();
        cx.subscribe(&question, |s, _, event, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
                s.ask(cx)
            }
        })
        .detach();
        let weak = cx.weak_entity();
        window.on_window_should_close(cx, move |_, cx| {
            weak.update(cx, |s, cx| {
                if s.locked() {
                    s.status = if s.busy {
                        "Wait for the current operation to finish."
                    } else if s.edit.is_some() {
                        "Save or cancel your edit before closing."
                    } else {
                        "Stop recording before closing AutoDoc."
                    }
                    .into();
                    cx.notify();
                    false
                } else {
                    true
                }
            })
            .unwrap_or(true)
        });
        let mut view = Self {
            lib,
            meetings: Arc::default(),
            hits: Vec::new(),
            selected: None,
            doc: Arc::default(),
            transcript: false,
            rows: ListState::new(0, ListAlignment::Top, px(300.)),
            sidebar: ListState::new(0, ListAlignment::Top, px(150.)),
            search,
            editor,
            question,
            revision: Arc::default(),
            edit: None,
            busy: false,
            status: String::new(),
            answer: String::new(),
            ask_all: false,
            settings: false,
            screen: false,
            system: false,
            language: "en",
            events: Vec::new(),
            choice: None,
            recording: None,
            stopping: false,
        };
        view.refresh(None, cx);
        view
    }

    fn task<T: Send + 'static>(
        &mut self,
        label: &str,
        work: impl FnOnce() -> Result<T> + Send + 'static,
        done: impl FnOnce(&mut Self, T, &mut Context<Self>) + 'static,
        cx: &mut Context<Self>,
    ) {
        self.busy = true;
        self.status = label.into();
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = cx.background_executor().spawn(async move { work() }).await;
            let _ = this.update(cx, |s, cx| {
                s.busy = false;
                s.status.clear();
                match result {
                    Ok(v) => done(s, v, cx),
                    Err(e) => s.status = e.to_string(),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn refresh(&mut self, path: Option<PathBuf>, cx: &mut Context<Self>) {
        let lib = self.lib.clone();
        let path = path.or_else(|| self.current().map(|m| m.path.clone()));
        self.task(
            "Loading library…",
            move || {
                let (meetings, skipped) = lib.list()?;
                let index = meetings
                    .iter()
                    .position(|m| Some(&m.path) == path.as_ref())
                    .or_else(|| (!meetings.is_empty()).then_some(0));
                let doc = index.map(|i| lib.load(&meetings[i])).unwrap_or_default();
                Ok((meetings, skipped, index, doc))
            },
            |s, (meetings, skipped, index, doc), cx| {
                s.hits.clear();
                s.sidebar.reset(0);
                s.meetings = Arc::new(meetings);
                s.selected = index;
                s.doc = Arc::new(doc);
                s.answer.clear();
                if skipped > 0 {
                    s.status = format!("Skipped {skipped} unreadable recordings.");
                }
                s.tab(s.doc.notes.is_empty() && !s.doc.transcript.is_empty(), 0);
                s.filter(cx);
            },
            cx,
        );
    }

    fn filter(&mut self, cx: &mut Context<Self>) {
        let counter = self.revision.clone();
        let version = counter.fetch_add(1, Ordering::Relaxed) + 1;
        let query = self.search.read(cx).value();
        let meetings = self.meetings.clone();
        let lib = self.lib.clone();
        cx.spawn(async move |this, cx| {
            if !query.is_empty() {
                Timer::after(Duration::from_millis(220)).await;
            }
            if counter.load(Ordering::Relaxed) != version {
                return;
            }
            let hits = cx
                .background_executor()
                .spawn(async move {
                    library::search(&lib, &meetings, &query, || {
                        counter.load(Ordering::Relaxed) != version
                    })
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                if s.revision.load(Ordering::Relaxed) == version {
                    s.hits = hits;
                    s.sidebar.reset(s.hits.len());
                    cx.notify();
                }
            });
        })
        .detach();
    }

    fn current(&self) -> Option<&Meeting> {
        self.selected.and_then(|i| self.meetings.get(i))
    }
    fn content(&self) -> &[Row] {
        if self.transcript {
            &self.doc.transcript
        } else {
            &self.doc.notes
        }
    }
    fn locked(&self) -> bool {
        self.busy || self.edit.is_some() || self.recording.is_some()
    }

    fn tab(&mut self, transcript: bool, row: usize) {
        self.transcript = transcript;
        self.rows.reset(self.content().len());
        self.rows.scroll_to(ListOffset {
            item_ix: row,
            offset_in_item: px(0.),
        });
    }

    fn select(&mut self, i: usize, cx: &mut Context<Self>) {
        if self.locked() {
            return;
        }
        let Some(hit) = self.hits.get(i) else {
            return;
        };
        let (index, transcript, row) = (hit.index, hit.transcript, hit.row);
        let m = self.meetings[index].clone();
        let lib = self.lib.clone();
        self.settings = false;
        self.task(
            "Opening meeting…",
            move || Ok(lib.load(&m)),
            move |s, doc, _| {
                s.selected = Some(index);
                s.doc = Arc::new(doc);
                s.answer.clear();
                s.tab(
                    transcript || (s.doc.notes.is_empty() && !s.doc.transcript.is_empty()),
                    row,
                );
            },
            cx,
        );
    }

    fn start_edit(&mut self, edit: Edit, value: String, w: &mut Window, cx: &mut Context<Self>) {
        self.editor.update(cx, |input, cx| {
            input.set_value(value, w, cx);
            input.focus(w, cx);
        });
        self.edit = Some(edit);
        cx.notify();
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let Some(edit) = self.edit.clone() else {
            return;
        };
        let text = self.editor.read(cx).value().to_string();
        let lib = self.lib.clone();
        let m = self.current().unwrap().clone();
        let revision = self.doc.revision.clone();
        let tab = self.transcript;
        self.task(
            "Saving…",
            move || {
                lib.save(&m, &edit, &text, revision.as_deref())?;
                Ok((
                    lib.load(&m),
                    if matches!(edit, Edit::Title) {
                        Some(text)
                    } else {
                        None
                    },
                ))
            },
            move |s, (doc, title), cx| {
                if let Some(title) = title {
                    Arc::make_mut(&mut s.meetings)[s.selected.unwrap()].title = title;
                }
                s.doc = Arc::new(doc);
                s.edit = None;
                s.answer.clear();
                s.tab(tab, 0);
                s.filter(cx);
                s.status = "Saved".into();
            },
            cx,
        );
    }

    fn ask(&mut self, cx: &mut Context<Self>) {
        if self.locked() {
            return;
        }
        let Some(m) = self.current() else {
            return;
        };
        let m = m.clone();
        let lib = self.lib.clone();
        let meetings = self.meetings.clone();
        let all = self.ask_all;
        let question = self.question.read(cx).value().to_string();
        let doc = self.doc.clone();
        self.task(
            "Asking local Ollama…",
            move || processing::ask(&lib, &meetings, &m, &doc, &question, all),
            |s, answer, _| s.answer = answer,
            cx,
        );
    }

    fn confirm(
        &mut self,
        message: &'static str,
        action: impl FnOnce(&mut Self, &mut Context<Self>) + 'static,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.locked() {
            return;
        }
        self.busy = true;
        let answer = window.prompt(
            PromptLevel::Warning,
            message,
            None,
            &["Cancel", "Continue"],
            cx,
        );
        cx.spawn(async move |this, cx| {
            let confirmed = matches!(answer.await, Ok(1));
            let _ = this.update(cx, |s, cx| {
                s.busy = false;
                if confirmed {
                    action(s, cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn remove(&mut self, cx: &mut Context<Self>) {
        let lib = self.lib.clone();
        let m = self.current().unwrap().clone();
        self.task(
            "Moving recording to trash…",
            move || lib.trash(&m),
            |s, _, cx| s.refresh(None, cx),
            cx,
        );
    }

    fn process(&mut self, automatic: bool, transcribe: bool, cx: &mut Context<Self>) {
        let lib = self.lib.clone();
        let m = self.current().unwrap().clone();
        let expected = self.doc.revision.clone();
        self.task(
            "Processing locally…",
            move || {
                if transcribe {
                    processing::transcribe(&lib, &m)?;
                }
                let result = if !transcribe || automatic {
                    processing::summarize(&lib, &m,expected.as_deref())
                } else {
                    Ok(())
                };
                Ok((lib.load(&m), result))
            },
            move |s, (doc, result), cx| {
                s.doc = Arc::new(doc);
                s.tab(s.doc.notes.is_empty() || (transcribe && !automatic), 0);
                s.answer.clear();
                s.filter(cx);
                if let Err(e) = result {
                    s.status = e.to_string();
                } else if transcribe && !automatic && !s.doc.notes.is_empty() {
                    s.status = "Transcript replaced. Review notes and regenerate them to update references.".into();
                }
            },
            cx,
        );
    }

    fn play(&mut self, ms: u64, cx: &mut Context<Self>) {
        let m = self.current().unwrap().clone();
        let lib = self.lib.clone();
        self.task(
            "Playing in FFplay · close the player to return",
            move || media::play(&lib, &m, ms),
            |_, _, _| {},
            cx,
        );
    }

    fn export(&mut self, format: &'static str, cx: &mut Context<Self>) {
        let Some(base) = directories::BaseDirs::new() else {
            return;
        };
        let m = self.current().unwrap().clone();
        let doc = self.doc.clone();
        let transcript = self.transcript;
        let prompt = cx.prompt_for_new_path(base.home_dir(), Some(&format!("AutoDoc.{format}")));
        cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(path))) = prompt.await else {
                return;
            };
            let result = cx
                .background_executor()
                .spawn(async move {
                    export::save(
                        &path,
                        format,
                        &m,
                        if transcript {
                            &doc.transcript
                        } else {
                            &doc.notes
                        },
                    )
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                s.status = result
                    .map(|_| "Export saved".into())
                    .unwrap_or_else(|e| e.to_string());
                cx.notify();
            });
        })
        .detach();
    }

    fn record(&mut self, cx: &mut Context<Self>) {
        if self.locked() {
            return;
        }
        self.recording = Some(media::capture(
            self.lib.clone(),
            self.screen,
            self.system,
            self.language.into(),
            self.choice.take().and_then(|i| self.events.get(i).cloned()),
        ));
        self.events.clear();
        self.settings = false;
        self.status.clear();
        cx.spawn(async move |this, cx| {
            loop {
                Timer::after(Duration::from_millis(250)).await;
                let keep = this.update(cx, Self::poll_recording);
                if !matches!(keep, Ok(true)) {
                    break;
                }
            }
        })
        .detach();
        cx.notify();
    }

    fn poll_recording(&mut self, cx: &mut Context<Self>) -> bool {
        cx.notify();
        let Some(recording) = self.recording.as_ref() else {
            return false;
        };
        if !recording.worker.is_finished() {
            return true;
        }
        self.stopping = false;
        match self.recording.take().unwrap().worker.join() {
            Ok(Ok(path)) => self.after_recording(path, cx),
            Ok(Err(e)) => self.status = e.to_string(),
            Err(_) => self.status = "Recording stopped unexpectedly".into(),
        }
        false
    }

    fn after_recording(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        let lib = self.lib.clone();
        self.task(
            "Recording saved · loading library…",
            move || {
                let (meetings, _) = lib.list()?;
                let index = meetings
                    .iter()
                    .position(|m| m.path == path)
                    .ok_or_else(|| anyhow::anyhow!("Recording unavailable"))?;
                Ok((meetings, index))
            },
            |s, (meetings, i), cx| {
                s.hits.clear();
                s.sidebar.reset(0);
                s.meetings = Arc::new(meetings);
                s.selected = Some(i);
                s.doc = Arc::default();
                s.answer.clear();
                s.tab(false, 0);
                s.filter(cx);
                if std::env::var_os("AUTODOC_WHISPER_MODEL").is_some() {
                    s.process(true, true, cx);
                } else {
                    s.status = "Recording saved · configure whisper.cpp to transcribe.".into();
                }
            },
            cx,
        );
    }

    fn meeting_row(&mut self, i: usize, cx: &mut Context<Self>) -> AnyElement {
        let Some(h) = self.hits.get(i) else {
            return div().into_any_element();
        };
        let m = &self.meetings[h.index];
        let selected = self.selected == Some(h.index);
        let hover = cx.theme().accent;
        v_flex()
            .id(("meeting", i))
            .mx_2()
            .p_3()
            .gap_1()
            .rounded_lg()
            .cursor_pointer()
            .when(selected, |d| d.bg(hover))
            .hover(move |d| d.bg(hover))
            .child(
                div()
                    .truncate()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(m.title.clone()),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(cx.theme().muted_foreground)
                    .child(format!(
                        "{}   ·   {}",
                        m.date(),
                        clock(m.duration.saturating_mul(1000))
                    )),
            )
            .when(!h.excerpt.is_empty(), |d| {
                d.child(div().text_xs().truncate().child(h.excerpt.clone()))
            })
            .on_click(cx.listener(move |s, _, _, cx| s.select(i, cx)))
            .into_any_element()
    }

    fn line(&mut self, i: usize, cx: &mut Context<Self>) -> AnyElement {
        let Some(row) = self.content().get(i) else {
            return div().into_any_element();
        };
        let mut head = h_flex().gap_2().child(
            div()
                .font_weight(FontWeight::SEMIBOLD)
                .child(row.heading.clone()),
        );
        if let Some(ms) = row.time {
            head = head.child(
                Button::new(("time", i))
                    .xsmall()
                    .link()
                    .label(clock(ms))
                    .disabled(self.locked())
                    .on_click(cx.listener(move |s, _, _, cx| s.play(ms, cx))),
            );
        }
        if !self.lib.store.read_only
            && let Some(edit) = row.edit.clone()
        {
            let (label, value) = if self.transcript {
                ("Rename", row.heading.clone())
            } else {
                ("Edit", row.text.clone())
            };
            head = head.child(
                Button::new(("edit", i))
                    .xsmall()
                    .ghost()
                    .label(label)
                    .disabled(self.locked())
                    .on_click(cx.listener(move |s, _, w, cx| {
                        s.start_edit(edit.clone(), value.clone(), w, cx)
                    })),
            );
        }
        v_flex()
            .px_6()
            .py_3()
            .gap_1()
            .child(head)
            .child(div().line_height(px(23.)).child(row.text.clone()))
            .into_any_element()
    }

    fn recording_options(&self, cx: &mut Context<Self>) -> Div {
        let mut languages = h_flex().flex_wrap().gap_2();
        for code in LANGUAGES {
            languages = languages.child(
                button(code)
                    .when(code == self.language, |b| b.primary())
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.language = code;
                        cx.notify();
                    })),
            );
        }
        let mut tracks = h_flex().gap_2();
        let screen = if self.screen {
            "Entire screen  ·  On"
        } else {
            "Entire screen  ·  Off"
        };
        tracks = tracks.child(button(screen).on_click(cx.listener(|s, _, _, cx| {
            s.screen = !s.screen;
            cx.notify();
        })));
        if cfg!(windows) {
            let system = if self.system {
                "System audio  ·  On"
            } else {
                "System audio  ·  Off"
            };
            tracks = tracks.child(button(system).on_click(cx.listener(|s, _, _, cx| {
                s.system = !s.system;
                cx.notify();
            })));
        }
        let label = if cfg!(windows) {
            "Read next 24 hours from Outlook (classic)"
        } else {
            "Read next 24 hours from Calendar"
        };
        let mut events = v_flex()
            .gap_2()
            .child(
                button(label)
                    .disabled(self.busy)
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.choice = None;
                        s.events.clear();
                        s.task(
                            "Reading local calendar…",
                            calendar::upcoming,
                            |s, events, _| {
                                if events.is_empty() {
                                    s.status = "No upcoming meetings.".into();
                                }
                                s.events = events;
                            },
                            cx,
                        );
                    })),
            );
        if !self.events.is_empty() {
            events = events.child(
                button("No event")
                    .when(self.choice.is_none(), |b| b.primary())
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.choice = None;
                        cx.notify();
                    })),
            );
            let mut choices = v_flex()
                .id("calendar")
                .overflow_y_scroll()
                .max_h(px(120.))
                .gap_1();
            for (i, event) in self.events.iter().enumerate() {
                choices = choices.child(
                    Button::new(("event", i))
                        .small()
                        .label(event.label())
                        .when(self.choice == Some(i), |b| b.primary())
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.choice = Some(i);
                            cx.notify();
                        })),
                );
            }
            events = events.child(choices);
        }
        let actions =
            h_flex()
                .gap_2()
                .child(
                    button("Start recording")
                        .danger()
                        .disabled(self.busy)
                        .on_click(cx.listener(|s, _, _, cx| s.record(cx))),
                )
                .child(button("Cancel").disabled(self.busy).on_click(cx.listener(
                    |s, _, _, cx| {
                        s.events.clear();
                        s.choice = None;
                        s.settings = false;
                        cx.notify();
                    },
                )));
        let details = "Uses FFmpeg. Automatic transcription requires whisper-cli and AUTODOC_WHISPER_MODEL. Notes use local Ollama.";
        let reminder = "The default microphone will be recorded. Make sure everyone has agreed before you start.";
        v_flex()
            .p_6()
            .gap_4()
            .child(
                div()
                    .text_xl()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("New recording"),
            )
            .child(reminder)
            .child(tracks)
            .child("Meeting language")
            .child(languages)
            .child("Use a calendar event as the recording title")
            .child(events)
            .child(
                div()
                    .text_sm()
                    .text_color(cx.theme().muted_foreground)
                    .child(details),
            )
            .child(actions)
    }
}

impl Render for Workspace {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let border = cx.theme().border;
        let locked = self.locked();
        let readonly = self.lib.store.read_only;
        let side = v_flex()
            .w(px(294.))
            .flex_shrink_0()
            .h_full()
            .border_r_1()
            .border_color(border)
            .child(
                v_flex()
                    .p_4()
                    .gap_4()
                    .child(
                        h_flex()
                            .justify_between()
                            .child(
                                div()
                                    .text_xl()
                                    .font_weight(FontWeight::BOLD)
                                    .child("AutoDoc"),
                            )
                            .child(
                                button(if cx.theme().is_dark() {
                                    "Light mode"
                                } else {
                                    "Dark mode"
                                })
                                .ghost()
                                .on_click(cx.listener(
                                    |_, _, w, cx| {
                                        let mode = if cx.theme().is_dark() {
                                            ThemeMode::Light
                                        } else {
                                            ThemeMode::Dark
                                        };
                                        Theme::change(mode, Some(w), cx);
                                        cx.notify();
                                    },
                                )),
                            ),
                    )
                    .when(!readonly, |d| {
                        d.child(button("New recording").primary().disabled(locked).on_click(
                            cx.listener(|s, _, _, cx| {
                                s.settings = true;
                                cx.notify();
                            }),
                        ))
                    })
                    .child(Input::new(&self.search).cleanable(true))
                    .child(
                        h_flex()
                            .justify_between()
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(muted)
                                    .child(format!("MEETINGS   {}", self.hits.len())),
                            )
                            .child(
                                button("Refresh")
                                    .ghost()
                                    .disabled(locked)
                                    .on_click(cx.listener(|s, _, _, cx| s.refresh(None, cx))),
                            ),
                    ),
            )
            .child(
                list(
                    self.sidebar.clone(),
                    cx.processor(|s, i, _, cx| s.meeting_row(i, cx)),
                )
                .flex_1()
                .w_full(),
            )
            .child(div().p_4().text_xs().text_color(muted).child(if readonly {
                "Read-only library"
            } else {
                "Native preview  ·  Local library"
            }));
        let mut body = v_flex().size_full().min_w_0();
        if let Some(c) = &self.recording {
            body = body.child(
                h_flex()
                    .px_6()
                    .py_3()
                    .gap_4()
                    .bg(cx.theme().danger)
                    .text_color(cx.theme().danger_foreground)
                    .child(format!(
                        "●   Recording    {}",
                        clock(c.started.elapsed().as_millis() as u64)
                    ))
                    .child(
                        button(if self.stopping {
                            "Saving…"
                        } else {
                            "Stop recording"
                        })
                        .disabled(self.stopping)
                        .on_click(cx.listener(|s, _, _, cx| {
                            if let Some(c) = &s.recording {
                                let _ = c.stop.send(());
                            }
                            s.stopping = true;
                            cx.notify();
                        })),
                    ),
            );
        }
        if self.settings {
            body = body.child(
                div()
                    .id("options")
                    .flex_1()
                    .overflow_y_scroll()
                    .child(self.recording_options(cx)),
            );
        } else if let Some(m) = self.current() {
            let title = m.title.clone();
            let mut toolbar = h_flex()
                .flex_wrap()
                .gap_2()
                .child(
                    button("Notes")
                        .when(!self.transcript, |b| b.primary())
                        .disabled(locked)
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.tab(false, 0);
                            cx.notify();
                        })),
                )
                .child(
                    button("Transcript")
                        .when(self.transcript, |b| b.primary())
                        .disabled(locked)
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.tab(true, 0);
                            cx.notify();
                        })),
                )
                .child(
                    button("Play")
                        .disabled(locked)
                        .on_click(cx.listener(|s, _, _, cx| s.play(0, cx))),
                );
            if !readonly {
                toolbar = toolbar.child(button("Rename meeting").disabled(locked).on_click(
                    cx.listener(move |s, _, w, cx| s.start_edit(Edit::Title, title.clone(), w, cx)),
                ));
                if self.doc.warning.is_empty() {
                    if self.doc.notes.is_empty() || self.doc.revision.is_some() {
                        toolbar = toolbar.child(button("Add note").disabled(locked).on_click(
                            cx.listener(|s, _, w, cx| {
                                s.tab(false, 0);
                                s.start_edit(Edit::Append, String::new(), w, cx);
                            }),
                        ));
                    }
                    if self.doc.transcript.is_empty() || self.doc.notes.is_empty() {
                        toolbar = toolbar.child(
                            button(if self.doc.transcript.is_empty() {
                                "Transcribe"
                            } else {
                                "Generate notes"
                            })
                            .disabled(locked)
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.process(false, s.doc.transcript.is_empty(), cx)
                            })),
                        );
                    }
                    if !self.doc.transcript.is_empty()
                        && (self.transcript || self.doc.revision.is_some())
                    {
                        let (label, message) = if self.transcript {
                            (
                                "Reprocess transcript",
                                "Replace this transcript? Existing notes will still refer to the earlier version.",
                            )
                        } else {
                            (
                                "Regenerate notes",
                                "Replace these notes, including your edits, with newly generated notes?",
                            )
                        };
                        toolbar = toolbar.child(button(label).disabled(locked).on_click(
                            cx.listener(move |s, _, w, cx| {
                                s.confirm(
                                    message,
                                    |s, cx| s.process(false, s.transcript, cx),
                                    w,
                                    cx,
                                );
                            }),
                        ));
                    }
                }
                toolbar = toolbar.child(button("Delete").ghost().disabled(locked).on_click(
                    cx.listener(|s, _, w, cx| {
                        s.confirm(
                            "Move this recording, transcript and notes to the trash?",
                            Self::remove,
                            w,
                            cx,
                        );
                    }),
                ));
            }
            let mut header = v_flex()
                .px_6()
                .py_4()
                .gap_2()
                .border_b_1()
                .border_color(border)
                .child(
                    div()
                        .text_xl()
                        .font_weight(FontWeight::BOLD)
                        .truncate()
                        .child(m.title.clone()),
                )
                .child(div().text_sm().text_color(muted).child(format!(
                    "{}    /    {}    /    {}",
                    m.date(),
                    clock(m.duration.saturating_mul(1000)),
                    m.language
                )))
                .child(toolbar);
            for warning in &self.doc.warning {
                header = header.child(div().text_color(cx.theme().danger).child(*warning));
            }
            if self.edit.is_some() {
                header = header.child(Input::new(&self.editor)).child(
                    h_flex()
                        .gap_2()
                        .child(
                            button("Save")
                                .primary()
                                .disabled(self.busy)
                                .on_click(cx.listener(|s, _, _, cx| s.save(cx))),
                        )
                        .child(button("Cancel").disabled(self.busy).on_click(cx.listener(
                            |s, _, _, cx| {
                                s.edit = None;
                                cx.notify();
                            },
                        ))),
                );
            }
            body = body.child(header);
            if self.content().is_empty() {
                body = body.child(div().flex_1().p_6().text_color(muted).child(
                    if self.transcript {
                        "No transcript yet."
                    } else {
                        "No notes yet."
                    },
                ));
            } else {
                body = body
                    .child(
                        list(self.rows.clone(), cx.processor(|s, i, _, cx| s.line(i, cx)))
                            .flex_1()
                            .w_full(),
                    )
                    .child(
                        h_flex()
                            .gap_2()
                            .px_6()
                            .py_2()
                            .child(button("Copy").ghost().on_click(cx.listener(|s, _, _, cx| {
                                cx.write_to_clipboard(ClipboardItem::new_string(export::text(
                                    s.current().unwrap(),
                                    s.content(),
                                    false,
                                )));
                                s.status = "Copied to clipboard".into();
                                cx.notify();
                            })))
                            .children([("Markdown", "md"), ("Word", "docx"), ("PDF", "pdf")].map(
                                |(label, format)| {
                                    button(label).ghost().on_click(
                                        cx.listener(move |s, _, _, cx| s.export(format, cx)),
                                    )
                                },
                            )),
                    );
            }
            if !self.answer.is_empty() {
                body = body.child(
                    div()
                        .id("answer")
                        .px_6()
                        .py_2()
                        .max_h(px(165.))
                        .overflow_y_scroll()
                        .bg(cx.theme().accent)
                        .child(self.answer.clone()),
                );
            }
            body = body.child(
                h_flex()
                    .gap_2()
                    .px_6()
                    .py_3()
                    .border_t_1()
                    .border_color(border)
                    .child(
                        button(if self.ask_all {
                            "All meetings"
                        } else {
                            "This meeting"
                        })
                        .disabled(locked)
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.ask_all = !s.ask_all;
                            s.answer.clear();
                            cx.notify();
                        })),
                    )
                    .child(Input::new(&self.question).cleanable(true).disabled(locked))
                    .child(
                        button("Ask AI")
                            .primary()
                            .disabled(locked)
                            .on_click(cx.listener(|s, _, _, cx| s.ask(cx))),
                    ),
            );
        } else {
            body = body.child(
                v_flex()
                    .size_full()
                    .justify_center()
                    .items_center()
                    .gap_3()
                    .child(
                        div()
                            .text_xl()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("Your meeting library"),
                    )
                    .child(div().text_color(muted).child(if readonly {
                        "No meetings available."
                    } else {
                        "Start a recording to see your notes and transcript here."
                    })),
            );
        }
        if !self.status.is_empty() {
            body = body.child(
                div()
                    .px_6()
                    .py_3()
                    .bg(cx.theme().accent)
                    .text_sm()
                    .child(self.status.clone()),
            );
        }
        h_flex()
            .size_full()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .text_sm()
            .child(side)
            .child(body)
    }
}
