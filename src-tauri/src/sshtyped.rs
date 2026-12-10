//! What a person typed at their own ssh's question for a password or a key's passphrase, kept so the app's own
//! visit to that computer (to read what an agent's CLI has saved there) gets in the way their ssh did.
//!
//! Kept in memory only, under the ssh process it was typed to, and dropped when that process is gone or the
//! other computer refuses it once. It is never written anywhere, never sent to the interface, and given back
//! only to a question spelled exactly as the one it answered.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const MOST_LINE: usize = 1024;
const MOST_QUESTIONS: usize = 4;
const MOST_PROCESSES: usize = 32;
const MOST_SHOWN: usize = 512;
const MOST_PARAMS: usize = 32;
/// How long an answer typed before the app had seen which ssh asked waits for that ssh to be seen.
const HOLD: Duration = Duration::from_secs(5);

fn wipe(text: &mut String) {
    // Zero bytes are valid UTF-8, so the string stays a string while it is being cleared.
    unsafe { for byte in text.as_bytes_mut() { std::ptr::write_volatile(byte, 0); } }
    text.clear();
}

/// A question as ssh words it, made comparable: single-spaced, with no space around it, in lower case.
pub fn normal(question: &str) -> String {
    question.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// `line` when it is one of ssh's own questions for a password or for a key's passphrase, made comparable.
/// Any other line is nothing: a `Password:` asked by a program on the far side is not ssh's question.
pub fn question(line: &str) -> Option<String> {
    let text = normal(line);
    if text.is_empty() || text.len() > 400 || text.chars().any(char::is_control) { return None; }
    let named = |who: &str| !who.contains(' ') && who.split_once('@').is_some_and(|(user, host)| !user.is_empty() && !host.is_empty());
    let password = text.strip_suffix("'s password:").is_some_and(named);
    let asked_by_server = text.strip_prefix('(').and_then(|rest| rest.split_once(") "))
        .is_some_and(|(who, prompt)| named(who) && prompt.ends_with("password:"));
    let passphrase = text.strip_prefix("enter passphrase for key '").is_some_and(|rest| rest.len() > 2 && rest.ends_with("':"));
    (password || asked_by_server || passphrase).then_some(text)
}

/// What a question on show is about: the computer a password is asked for, or the key file a passphrase opens.
#[derive(Debug, PartialEq)]
enum About { Computer(String), Key(PathBuf) }

fn about(line: &str) -> Option<About> {
    let text = line.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = text.to_lowercase();
    let host = |who: &str| who.rsplit_once('@').map(|(_, host)| host.to_string()).filter(|host| !host.is_empty()).map(About::Computer);
    if let Some(who) = lower.strip_suffix("'s password:") { return host(who); }
    if let Some((who, _)) = lower.strip_prefix('(').and_then(|rest| rest.split_once(") ")) { return host(who); }
    const KEY: &str = "enter passphrase for key '";
    // The file keeps its own letters: the words before it are plain ASCII, so the same length in either spelling.
    let file = lower.starts_with(KEY).then(|| text.get(KEY.len()..)).flatten()?.strip_suffix("':")?;
    let file = PathBuf::from(file);
    file.is_absolute().then_some(About::Key(file))
}

/// The ssh process a terminal is in, as the app last saw it: what it was started for and the address it reached.
pub struct Ssh<'a> { pub process: &'a str, pub host: Option<&'a str>, pub address: Option<&'a str> }

impl Ssh<'_> {
    /// Whether a question naming `host` is about the computer this ssh was started for.
    fn names(&self, host: &str) -> bool {
        let bare = |name: &str| name.trim_start_matches('[').trim_end_matches(']').to_string();
        let host = bare(host);
        let same = |known: &str| match (bare(known).parse::<std::net::IpAddr>(), host.parse::<std::net::IpAddr>()) {
            (Ok(known), Ok(asked)) => known.to_canonical() == asked.to_canonical(),
            _ => bare(known).eq_ignore_ascii_case(&host),
        };
        self.host.is_some_and(same) || self.address.is_some_and(same)
    }
}

#[derive(Default, PartialEq)]
enum Escape { #[default] None, Started, Csi, Ss3, Text, TextEscape }

/// What a terminal's output currently ends with: the line the cursor is on, as far as the output itself tells it,
/// with colours, cursor moves and titles left out. It is followed for every terminal so that an Enter written while
/// one of ssh's own questions is on show is known for that question's answer at once, before the app has had a look
/// at which ssh asked. It holds one line of at most `MOST_SHOWN` characters, and none of it is logged or sent anywhere.
#[derive(Default)]
pub struct Shown {
    cells: Vec<char>,
    cursor: usize,
    /// The screen row the line is on, when the output named it (`ESC [ row ; column H`).
    row: Option<u32>,
    saved: Option<(Option<u32>, usize)>,
    spoiled: bool,
    escape: Escape,
    params: String,
    /// How many lines were begun so far: each time the line is left or wiped, what is written next is another.
    begun: u64,
    asking: Option<(String, u64)>,
}

impl Shown {
    pub fn feed(&mut self, output: &str) {
        for ch in output.chars() { self.take(ch); }
        let now = if self.spoiled || self.cells.iter().rev().find(|c| !c.is_whitespace()) != Some(&':') { None }
            else { question(&self.cells.iter().collect::<String>()) };
        self.asking = now.map(|question| (question, self.begun));
    }

    /// The line on show as it was written, when it can be told whole.
    pub fn line(&self) -> Option<String> { (!self.spoiled).then(|| self.cells.iter().collect()) }

    /// ssh's question on show, made comparable, and which line it is on. A question asked again after a wrong
    /// answer is on a later line even when both arrive together; one only coloured, or with the cursor moved over
    /// it, is on the same line.
    pub fn asking(&self) -> Option<&(String, u64)> { self.asking.as_ref() }

    fn take(&mut self, ch: char) {
        match self.escape {
            Escape::None => {}
            Escape::Started => {
                self.escape = Escape::None;
                match ch {
                    '[' => { self.escape = Escape::Csi; self.params.clear(); }
                    'P' | ']' | '_' | '^' | 'X' => self.escape = Escape::Text,
                    // SS3, and the choice of a character set, are one character more.
                    'O' | '(' | ')' | '*' | '+' | '-' | '.' | '/' | '#' | '%' | ' ' => self.escape = Escape::Ss3,
                    '7' => self.saved = Some((self.row, self.cursor)),
                    '8' => if let Some((row, column)) = self.saved { self.go(row, column) },
                    'D' => self.down(1),
                    'E' => { self.cursor = 0; self.down(1); }
                    'M' => self.up(1),
                    'c' => { self.clear(); self.row = None; self.cursor = 0; }
                    _ => {}
                }
                return;
            }
            Escape::Csi => {
                if ('\u{40}'..='\u{7e}').contains(&ch) { self.escape = Escape::None; self.csi(ch); }
                else if self.params.len() <= MOST_PARAMS { self.params.push(ch); }
                return;
            }
            Escape::Ss3 => { self.escape = Escape::None; return; }
            Escape::Text => {
                if ch == '\u{7}' { self.escape = Escape::None; } else if ch == '\u{1b}' { self.escape = Escape::TextEscape; }
                return;
            }
            Escape::TextEscape => { self.escape = if ch == '\\' { Escape::None } else { Escape::Text }; return; }
        }
        match ch {
            '\u{1b}' => self.escape = Escape::Started,
            '\u{9b}' => { self.escape = Escape::Csi; self.params.clear(); }
            '\r' => self.cursor = 0,
            '\n' | '\u{b}' | '\u{c}' => self.down(1),
            '\u{8}' => self.cursor = self.cursor.saturating_sub(1),
            '\t' => self.cursor = ((self.cursor / 8 + 1) * 8).min(MOST_SHOWN),
            c if c.is_control() => {}
            c => self.put(c),
        }
    }

    fn csi(&mut self, last: char) {
        if self.params.len() > MOST_PARAMS { return; }
        if let Some(private) = self.params.strip_prefix('?') {
            // The other screen: what is on show there is not the line that was.
            if matches!(last, 'h' | 'l') && private.split(';').any(|mode| matches!(mode, "47" | "1047" | "1049")) { self.clear(); }
            return;
        }
        // Other private sequences, and those with an intermediate (`0 q`), move nothing on the line.
        if self.params.starts_with(['>', '<', '=']) || self.params.contains(|c: char| (' '..='/').contains(&c)) { return; }
        let numbers: Vec<usize> = self.params.split(';').map(|n| n.parse().unwrap_or(0)).collect();
        let first = numbers.first().copied().unwrap_or(0);
        let count = first.clamp(1, MOST_SHOWN);
        match last {
            'A' => self.up(count),
            'B' | 'e' => self.down(count),
            'C' | 'a' => self.cursor = (self.cursor + count).min(MOST_SHOWN),
            'D' => self.cursor = self.cursor.saturating_sub(count),
            'E' => { self.cursor = 0; self.down(count); }
            'F' => { self.cursor = 0; self.up(count); }
            'G' | '`' => self.cursor = count - 1,
            'H' | 'f' => self.go(Some(count as u32), numbers.get(1).copied().unwrap_or(0).clamp(1, MOST_SHOWN) - 1),
            'd' => self.go(Some(count as u32), self.cursor),
            'K' | 'J' => match first {
                0 => self.cells.truncate(self.cursor),
                1 => self.blank(0, self.cursor + 1),
                2 => self.clear(),
                _ => {}
            },
            'X' => self.blank(self.cursor, self.cursor + count),
            'P' => { let end = (self.cursor + count).min(self.cells.len()); if self.cursor < end { self.cells.drain(self.cursor..end); } }
            '@' => if self.cursor < self.cells.len() {
                self.cells.splice(self.cursor..self.cursor, std::iter::repeat_n(' ', count));
                self.cells.truncate(MOST_SHOWN);
            },
            // The rows move under the cursor: the line it is on now is another one.
            'S' | 'T' | 'L' | 'M' => self.clear(),
            'r' => self.go(Some(1), 0),
            's' if self.params.is_empty() => self.saved = Some((self.row, self.cursor)),
            'u' if self.params.is_empty() => if let Some((row, column)) = self.saved { self.go(row, column) },
            _ => {}
        }
    }

    fn put(&mut self, c: char) {
        if self.cursor >= MOST_SHOWN { self.spoiled = true; return; }
        if self.cursor < self.cells.len() { self.cells[self.cursor] = c; } else { self.cells.resize(self.cursor, ' '); self.cells.push(c); }
        self.cursor += 1;
    }
    fn blank(&mut self, from: usize, to: usize) {
        for cell in self.cells.iter_mut().take(to).skip(from) { *cell = ' '; }
    }
    fn clear(&mut self) { self.cells.clear(); self.spoiled = false; self.begun += 1; }
    /// Another row: what is on it was not seen here.
    fn down(&mut self, rows: usize) { self.clear(); self.row = self.row.map(|row| row.saturating_add(rows as u32)); }
    fn up(&mut self, rows: usize) { self.clear(); self.row = self.row.map(|row| row.saturating_sub(rows as u32).max(1)); }
    fn go(&mut self, row: Option<u32>, column: usize) {
        if row.is_none() || row != self.row { self.clear(); self.row = row; }
        self.cursor = column.min(MOST_SHOWN);
    }
}

/// One answer typed to one question of one ssh process.
#[derive(Debug, PartialEq)]
pub struct Answer { pub process: String, pub question: String, pub text: String }

/// The question the next Enter answers, and the ssh process it is kept under. An empty process is one the app has
/// not seen yet; `host` then says which computer the question was about.
struct Asked { process: String, question: String, host: Option<String> }

/// An answer typed before the app had seen which ssh asked, waiting on its terminal for that ssh to be seen.
struct Held { question: String, text: String, host: Option<String>, at: Instant, serial: u64 }
impl Drop for Held { fn drop(&mut self) { wipe(&mut self.text); } }

/// What was typed into a terminal since its last Enter, as a program reading one hidden line receives it: the
/// keys that erase are followed, and what a terminal sends by itself (its answers, focus, a paste's brackets) is
/// left out. The line is cleared at every Enter and kept only when an ssh question is waiting for it.
#[derive(Default)]
pub struct Line {
    text: String, spoiled: bool, escape: Escape, asked: Option<Asked>,
    /// ssh's question that was on show at the last Enter written while one was, with the piece it was shown at.
    entered: Option<(String, u64)>,
    held: Arc<Mutex<Option<Held>>>,
    hold: Option<Duration>,
}

impl Line {
    /// The ssh process `process` is showing `question`: the line the next Enter ends is its answer.
    pub fn ask(&mut self, process: String, question: String) { self.asked = Some(Asked { process, question, host: None }); }

    /// The question on show is about to be answered by the app itself, with a password saved for that computer:
    /// nothing written to it now is something a person typed.
    pub fn unask(&mut self, shown: &Shown) {
        self.asked = None;
        if let Some(asking) = shown.asking() { self.entered = Some(asking.clone()); }
    }

    /// Whether `question` was already answered by an Enter while it was on show, and ssh has not shown it again
    /// since: a word from the interface that it is asked, arriving after that, is late and not a new question.
    pub fn answered(&self, question: &str, shown: &Shown) -> bool {
        let Some((entered, at)) = &self.entered else { return false };
        entered == question && !shown.asking().is_some_and(|(now, since)| now == question && since > at)
    }

    /// Takes what is about to be written to a terminal that shows `shown`, whose own ssh the app last saw as `ssh`
    /// (only when that process is still alive). An Enter written while one of ssh's own questions is on show answers
    /// it even when nobody had said it was asked: a password question about the computer that ssh was started for,
    /// or a passphrase for a key file on this computer. Its answer is kept under that ssh at once, or held on this
    /// line for a few seconds when the app has not seen the ssh yet (`attach`). What it cannot tell, such as a jump
    /// host's question, is left to the interface (`ask`).
    pub fn feed_shown(&mut self, data: &str, shown: &Shown, ssh: Option<Ssh>) -> Option<Answer> {
        if data.contains(['\r', '\n']) {
            if let Some((question, since)) = shown.asking().cloned() {
                let first = self.entered.as_ref() != Some(&(question.clone(), since));
                if first && self.asked.is_none() {
                    self.asked = shown.line().and_then(|line| match about(&line)? {
                        About::Computer(host) => match &ssh {
                            Some(ssh) => ssh.names(&host).then(|| Asked { process: ssh.process.into(), question: question.clone(), host: None }),
                            None => Some(Asked { process: String::new(), question: question.clone(), host: Some(host) }),
                        },
                        About::Key(file) => file.is_file()
                            .then(|| Asked { process: ssh.as_ref().map(|ssh| ssh.process.to_string()).unwrap_or_default(), question: question.clone(), host: None }),
                    });
                }
                self.entered = Some((question, since));
            }
        }
        let (asked, text) = self.take(data)?;
        if !asked.process.is_empty() { return Some(Answer { process: asked.process, question: asked.question, text }); }
        static SERIAL: AtomicU64 = AtomicU64::new(1);
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        *self.held.lock().unwrap_or_else(|e| e.into_inner()) = Some(Held { question: asked.question, text, host: asked.host, at: Instant::now(), serial });
        // Wiped when its time is up, whether or not the app has had another look by then.
        let (slot, wait) = (Arc::clone(&self.held), self.hold.unwrap_or(HOLD));
        std::thread::spawn(move || {
            std::thread::sleep(wait);
            let mut slot = slot.lock().unwrap_or_else(|e| e.into_inner());
            if slot.as_ref().is_some_and(|held| held.serial == serial) { *slot = None; }
        });
        None
    }

    /// Whether an answer is waiting for the app to see which ssh it was typed to.
    pub fn holding(&self) -> bool { self.held.lock().unwrap_or_else(|e| e.into_inner()).is_some() }

    /// What a look at this terminal's processes begun at `seen` showed of its own ssh: an ssh (`Some(Some)`), none
    /// (`Some(None)`), or nothing that could be told (`None`). A held answer goes to the ssh shown when its question
    /// was about the computer that ssh was started for; it is wiped when no ssh is shown, when another computer's
    /// is, and when its time is up. A look begun before the Enter tells nothing of it.
    pub fn attach(&mut self, ssh: Option<Option<Ssh>>, seen: Instant) -> Option<Answer> {
        let mut slot = self.held.lock().unwrap_or_else(|e| e.into_inner());
        let held = slot.as_ref()?;
        if held.at.elapsed() > self.hold.unwrap_or(HOLD) { *slot = None; return None; }
        if seen < held.at { return None; }
        let ssh = ssh?;
        let mut held = slot.take()?;
        let ssh = ssh.filter(|ssh| held.host.as_deref().is_none_or(|host| ssh.names(host)))?;
        Some(Answer { process: ssh.process.to_string(), question: std::mem::take(&mut held.question), text: std::mem::take(&mut held.text) })
    }

    /// Takes what was just sent to the terminal, and gives the answer when an Enter in it ended one.
    pub fn feed(&mut self, data: &str) -> Option<Answer> {
        self.take(data).map(|(asked, text)| Answer { process: asked.process, question: asked.question, text })
    }

    fn take(&mut self, data: &str) -> Option<(Asked, String)> {
        let mut answer = None;
        for ch in data.chars() {
            match self.escape {
                Escape::None => {}
                Escape::Started => {
                    self.escape = match ch { '[' => Escape::Csi, 'O' => Escape::Ss3, 'P' | ']' | '_' | '^' | 'X' => Escape::Text, _ => Escape::None };
                    continue;
                }
                Escape::Csi => { if ('\u{40}'..='\u{7e}').contains(&ch) { self.escape = Escape::None; } continue; }
                Escape::Ss3 => { self.escape = Escape::None; continue; }
                Escape::Text => {
                    if ch == '\u{7}' { self.escape = Escape::None; } else if ch == '\u{1b}' { self.escape = Escape::TextEscape; }
                    continue;
                }
                Escape::TextEscape => { self.escape = if ch == '\\' { Escape::None } else { Escape::Text }; continue; }
            }
            match ch {
                '\u{1b}' => self.escape = Escape::Started,
                '\r' | '\n' => {
                    let usable = !self.spoiled && !self.text.is_empty();
                    if let Some(asked) = self.asked.take() {
                        if usable && answer.is_none() { answer = Some((asked, self.text.clone())); }
                    }
                    self.clear();
                }
                '\u{7f}' | '\u{8}' => { self.text.pop(); }
                // Ctrl+U empties the line; Ctrl+C, Ctrl+D and Ctrl+Z leave the question unanswered.
                '\u{15}' => self.clear(),
                '\u{3}' | '\u{4}' | '\u{1a}' => { self.asked = None; self.clear(); }
                c if c.is_control() => self.spoiled = true,
                c => { if self.text.len() + c.len_utf8() > MOST_LINE { self.spoiled = true; } else { self.text.push(c); } }
            }
        }
        answer
    }

    fn clear(&mut self) { wipe(&mut self.text); self.spoiled = false; }
}

type Kept = HashMap<String, Vec<(String, String)>>;
fn drop_answers(mut answers: Vec<(String, String)>) { for (_, text) in &mut answers { wipe(text); } }

/// The answers typed to ssh's questions, by the ssh process each was typed to.
#[derive(Default)]
pub struct Typed { kept: Mutex<Kept> }

/// The one the app keeps while it runs.
pub fn typed() -> &'static Typed {
    static TYPED: OnceLock<Typed> = OnceLock::new();
    TYPED.get_or_init(Default::default)
}

impl Typed {
    fn kept(&self) -> std::sync::MutexGuard<'_, Kept> { self.kept.lock().unwrap_or_else(|e| e.into_inner()) }

    pub fn remember(&self, mut answer: Answer) {
        let mut kept = self.kept();
        if !kept.contains_key(&answer.process) && kept.len() >= MOST_PROCESSES {
            for (_, answers) in kept.drain() { drop_answers(answers); }
        }
        let answers = kept.entry(std::mem::take(&mut answer.process)).or_default();
        // A question asked again was answered wrongly the time before: the newer answer replaces the older.
        if let Some(at) = answers.iter().position(|(question, _)| *question == answer.question) { drop_answers(vec![answers.remove(at)]); }
        if answers.len() >= MOST_QUESTIONS { drop_answers(vec![answers.remove(0)]); }
        answers.push((answer.question, answer.text));
    }

    /// What was typed to the questions of that ssh process.
    pub fn answers(&self, process: &str) -> Vec<(String, String)> { self.kept().get(process).cloned().unwrap_or_default() }

    pub fn forget(&self, process: &str) { if let Some(answers) = self.kept().remove(process) { drop_answers(answers); } }

    /// Drops what was typed to every ssh process that is not among `alive`.
    pub fn keep_only(&self, alive: &[String]) {
        let mut kept = self.kept();
        if kept.is_empty() { return; }
        let gone: Vec<String> = kept.keys().filter(|process| !alive.contains(process)).cloned().collect();
        for process in gone { if let Some(answers) = kept.remove(&process) { drop_answers(answers); } }
    }
}

/// The answers as the app's own ssh is handed them, and the one among them typed to the question `asked`.
pub fn handed(answers: &[(String, String)]) -> String { serde_json::to_string(answers).unwrap_or_default() }
pub fn answer_to(handed: &str, asked: &str) -> Option<String> {
    let question = normal(asked);
    serde_json::from_str::<Vec<(String, String)>>(handed).ok()?.into_iter()
        .find(|(known, text)| *known == question && !text.is_empty()).map(|(_, text)| text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_sshs_own_questions_count() {
        assert_eq!(question("me@lab-pc's password: ").as_deref(), Some("me@lab-pc's password:"));
        assert_eq!(question("  Me@Lab-PC's   password:").as_deref(), Some("me@lab-pc's password:"));
        assert_eq!(question("(me@lab-pc) Password: ").as_deref(), Some("(me@lab-pc) password:"));
        assert_eq!(question(r"Enter passphrase for key 'C:\Users\me/.ssh/id_ed25519': ").as_deref(),
            Some(r"enter passphrase for key 'c:\users\me/.ssh/id_ed25519':"));
        // What a program on the far side asks, a question for something else, and a line that only looks like one.
        for line in ["Password:", "[sudo] password for me:", "Enter password:", "Verification code:", "me@lab-pc's password: hunter2",
            "no at sign's password:", "two words@lab's password:", "Enter passphrase for key '':", "", "Are you sure you want to continue connecting (yes/no)?"] {
            assert_eq!(question(line), None, "{line}");
        }
        assert_eq!(question(&format!("{}@lab's password:", "u".repeat(400))), None);
    }

    fn asked() -> Line {
        let mut line = Line::default();
        line.ask("7:1".into(), "me@lab-pc's password:".into());
        line
    }
    fn typed(line: &mut Line, data: &str) -> Option<String> { line.feed(data).map(|answer| answer.text) }

    #[test]
    fn the_line_typed_to_a_question_is_its_answer() {
        let mut line = asked();
        assert_eq!(line.feed("hun"), None);
        let answer = line.feed("ter2\r").unwrap();
        assert_eq!(answer, Answer { process: "7:1".into(), question: "me@lab-pc's password:".into(), text: "hunter2".into() });
        // The question was answered: the next line is nobody's.
        assert_eq!(line.feed("ls -la\r"), None);

        // What was typed before the question was noticed belongs to the same line.
        let mut early = Line::default();
        assert_eq!(early.feed("ssh me@lab-pc\r"), None);
        assert_eq!(early.feed("hunt"), None);
        early.ask("7:1".into(), "me@lab-pc's password:".into());
        assert_eq!(typed(&mut early, "er2\r").as_deref(), Some("hunter2"));
    }

    #[test]
    fn keys_that_erase_are_followed_and_what_the_terminal_sends_by_itself_is_left_out() {
        assert_eq!(typed(&mut asked(), "hunterr\u{7f}2\r").as_deref(), Some("hunter2"));
        assert_eq!(typed(&mut asked(), "wrong\u{15}hunter2\r").as_deref(), Some("hunter2"));
        // A paste's brackets, a focus report, a cursor position answer and the terminal's name are not typed.
        assert_eq!(typed(&mut asked(), "\u{1b}[200~hunter2\u{1b}[201~\r").as_deref(), Some("hunter2"));
        assert_eq!(typed(&mut asked(), "hun\u{1b}[I\u{1b}[12;40Rter\u{1b}P>|SpaleStudio(1.7.0)\u{1b}\\2\r").as_deref(), Some("hunter2"));
        // A sequence cut in two by the way it arrived is still one sequence.
        let mut cut = asked();
        assert_eq!(cut.feed("hunter\u{1b}[20"), None);
        assert_eq!(typed(&mut cut, "0~2\r").as_deref(), Some("hunter2"));
        assert_eq!(typed(&mut asked(), "pässwörd ✓\n").as_deref(), Some("pässwörd ✓"));
    }

    #[test]
    fn a_line_that_cannot_be_an_answer_is_not_kept() {
        assert_eq!(typed(&mut asked(), "\r"), None, "an empty line");
        assert_eq!(typed(&mut asked(), "hun\tter2\r"), None, "a key no hidden line takes");
        assert_eq!(typed(&mut asked(), &format!("{}\r", "x".repeat(MOST_LINE + 1))), None, "too long");
        // Ctrl+C leaves the question unanswered: the line typed after it is a command, not an answer.
        let mut left = asked();
        assert_eq!(left.feed("hunt\u{3}"), None);
        assert_eq!(left.feed("ssh me@other\r"), None);
        // Only the first line after the question answers it.
        assert_eq!(typed(&mut asked(), "hunter2\rsecond\r").as_deref(), Some("hunter2"));
        // With no question waiting nothing is ever handed out.
        assert_eq!(Line::default().feed("hunter2\r"), None);
    }

    fn shown(pieces: &[&str]) -> Shown {
        let mut shown = Shown::default();
        for piece in pieces { shown.feed(piece); }
        shown
    }
    fn on_show(shown: &Shown) -> Option<&str> { shown.asking().map(|(question, _)| question.as_str()) }

    // cmd.exe's start and a typed ssh, as ConPTY draws them.
    const START: &str = "\u{1b}[?9001h\u{1b}[?1004h\u{1b}[?25l\u{1b}[2J\u{1b}[m\u{1b}[HMicrosoft Windows [Version 10.0.26100.1]\r\n(c) Microsoft Corporation. All rights reserved.\u{1b}[4;1HC:\\work>\u{1b}]0;C:\\WINDOWS\\system32\\cmd.exe\u{7}\u{1b}[?25h";
    const ASKED: &str = "\r\n\u{1b}[?25l\u{1b}[1;33mme@lab-pc\u{1b}[m's password: \u{1b}[?25h";

    #[test]
    fn the_line_on_show_is_followed_through_colours_cursor_moves_and_repaints() {
        let mut seen = shown(&[START]);
        assert_eq!(seen.line().as_deref(), Some("C:\\work>"), "the title and the private modes are not on the line");
        seen.feed("ssh -p 2222 me@lab-pc");
        assert_eq!(on_show(&seen), None);
        seen.feed(ASKED);
        assert_eq!(on_show(&seen), Some("me@lab-pc's password:"));
        let first = seen.asking().unwrap().1;
        // A title, the cursor hidden and shown, a move to where it already is, and the line written again over
        // itself: the same line.
        seen.feed("\u{1b}]0;ssh\u{7}\u{1b}[?25l\u{1b}[5;23H\u{1b}[?25h");
        seen.feed("\r\u{1b}[1;33mme@lab-pc\u{1b}[m's password: \u{1b}[K");
        assert_eq!(seen.asking().map(|(_, at)| *at), Some(first));
        // A whole repaint after a resize draws it again where it was: still asked.
        seen.feed("\u{1b}[?25l\u{1b}[HMicrosoft Windows [Version 10.0.26100.1]\u{1b}[K\r\n(c) Microsoft Corporation. All rights reserved.\u{1b}[K\r\n\u{1b}[K\r\nC:\\work>ssh -p 2222 me@lab-pc\u{1b}[K\r\nme@lab-pc's password: \u{1b}[K\u{1b}[5;23H\u{1b}[?25h");
        assert_eq!(on_show(&seen), Some("me@lab-pc's password:"));
        // The Enter's new line ends it; asked again, even in the same piece of output, it is on another line.
        seen.feed("\r\n");
        assert_eq!(on_show(&seen), None);
        let before = seen.asking.clone();
        seen.feed("Permission denied, please try again.\r\nme@lab-pc's password: ");
        assert!(seen.asking().is_some_and(|(_, at)| *at > first) && before.is_none());
        let second = seen.asking().unwrap().1;
        seen.feed("\r\nPermission denied, please try again.\r\nme@lab-pc's password: ");
        assert!(seen.asking().is_some_and(|(_, at)| *at > second));

        // A sequence cut in two by the way the output arrived is still one sequence.
        let cut = shown(&["\r\nme@lab-pc's pass", "word: \u{1b}[", "?25h"]);
        assert_eq!(on_show(&cut), Some("me@lab-pc's password:"));
        let colour_cut = shown(&["\r\n\u{1b}[38;2;255;", "200;0mme@lab-pc\u{1b}[0m's password: "]);
        assert_eq!(on_show(&colour_cut), Some("me@lab-pc's password:"));
        // Drawn in parts at a column, with spaces skipped by a move, as ConPTY sometimes does.
        let parts = shown(&["\u{1b}[7;1Hme@lab-pc's\u{1b}[7;13Hpassword:"]);
        assert_eq!(on_show(&parts), Some("me@lab-pc's password:"));
        // Overwritten in place, erased, or moved off: not on show.
        assert_eq!(on_show(&shown(&["me@lab-pc's password: \rnothing here now\u{1b}[K"])), None);
        assert_eq!(on_show(&shown(&["\u{1b}[3;1Hme@lab-pc's password: \u{1b}[2K"])), None);
        assert_eq!(on_show(&shown(&["\u{1b}[3;1Hme@lab-pc's password: \u{1b}[4;1H"])), None);
        assert_eq!(on_show(&shown(&["me@lab-pc's password: \u{1b}[?1049h"])), None, "the other screen");
        // A program on the far side asking is not ssh, and a line too long to be held whole is nobody's.
        assert_eq!(on_show(&shown(&["[sudo] password for me: "])), None);
        assert_eq!(on_show(&shown(&[&format!("{}me@lab-pc's password: ", "x".repeat(MOST_SHOWN))])), None);
        assert!(shown(&[&"y".repeat(10 * MOST_SHOWN)]).cells.len() <= MOST_SHOWN, "it never grows past its limit");
        // Backspaces and a carriage return rewrite the line as a terminal does.
        assert_eq!(shown(&["abc\u{8}\u{8}XY\rZ"]).line().as_deref(), Some("ZXY"));
    }

    fn lab(process: &str) -> Ssh<'_> { Ssh { process, host: Some("lab-pc"), address: Some("10.0.0.5") } }
    fn answer(process: &str, question: &str, text: &str) -> Answer { Answer { process: process.into(), question: question.into(), text: text.into() } }

    #[test]
    fn an_enter_at_sshs_question_on_show_answers_it_before_anyone_said_it_was_asked() {
        let asked = shown(&[START, "ssh me@lab-pc", ASKED]);
        let mut line = Line::default();
        assert_eq!(line.feed_shown("hunter2\r", &asked, Some(lab("7:1"))), Some(answer("7:1", "me@lab-pc's password:", "hunter2")));
        // A second Enter on the same line is no second answer.
        assert_eq!(line.feed_shown("ls\r", &asked, Some(lab("7:1"))), None);
        // The interface's word that it was asked, arriving after the Enter, is late.
        let mut again = shown(&[START, "ssh me@lab-pc", ASKED]);
        assert!(line.answered("me@lab-pc's password:", &again));
        again.feed("\r\n");
        assert!(line.answered("me@lab-pc's password:", &again));
        // Asked again after a wrong one, it is new, though the answer and the question came out together.
        again.feed("Permission denied, please try again.\r\nme@lab-pc's password: ");
        assert!(!line.answered("me@lab-pc's password:", &again));
        assert_eq!(line.feed_shown("right\r", &again, Some(lab("7:1"))), Some(answer("7:1", "me@lab-pc's password:", "right")));
        again.feed("\r\nme@lab-pc:~$ ");
        assert_eq!(line.feed_shown("ls\r", &again, Some(lab("7:1"))), None, "nothing is asked at a shell's prompt");

        // A question naming the address that ssh reached is about its computer too; one naming another computer,
        // such as a jump host on the way, is left to the interface.
        let by_address = shown(&["\r\nme@10.0.0.5's password: "]);
        assert_eq!(Line::default().feed_shown("hunter2\r", &by_address, Some(lab("7:1"))).map(|a| a.process), Some("7:1".into()));
        let jump = shown(&["\r\n(hop@gate) Password: "]);
        let mut hop = Line::default();
        assert_eq!(hop.feed_shown("open\r", &jump, Some(lab("7:1"))), None);
        assert!(!hop.holding());
        // A question the interface had said was asked stays its own.
        let mut told = Line::default();
        told.ask("9:1".into(), "me@lab-pc's password:".into());
        assert_eq!(told.feed_shown("hunter2\r", &asked, Some(lab("7:1"))).map(|a| a.process), Some("9:1".into()));

        // A key's passphrase is taken when that key is a file on this computer.
        let dir = std::env::temp_dir().join(format!("spale-typed-key-{}", crate::core::new_uuid()));
        std::fs::create_dir_all(&dir).unwrap();
        let key = dir.join("id_ed25519");
        std::fs::write(&key, "key").unwrap();
        let passphrase = shown(&[&format!("\r\nEnter passphrase for key '{}': ", key.display())]);
        let kept = Line::default().feed_shown("open sesame\r", &passphrase, Some(lab("7:1"))).unwrap();
        assert_eq!((kept.process.as_str(), kept.text.as_str()), ("7:1", "open sesame"));
        assert_eq!(kept.question, normal(&format!("Enter passphrase for key '{}':", key.display())));
        let missing = shown(&[&format!("\r\nEnter passphrase for key '{}': ", dir.join("gone").display())]);
        assert_eq!(Line::default().feed_shown("open sesame\r", &missing, Some(lab("7:1"))), None);
        std::fs::remove_dir_all(&dir).unwrap();

        // The app answering with a password saved for that computer is nobody typing.
        let mut saved = Line::default();
        saved.unask(&asked);
        assert_eq!(saved.feed_shown("saved\r", &asked, Some(lab("7:1"))), None);
        assert!(!saved.holding());
    }

    #[test]
    fn an_answer_typed_before_its_ssh_was_seen_waits_for_that_ssh_and_is_wiped_otherwise() {
        let asked = shown(&["\r\nme@lab-pc's password: "]);
        let before = Instant::now();
        let mut line = Line::default();
        assert_eq!(line.feed_shown("hunter2\r", &asked, None), None);
        assert!(line.holding());
        // A look begun before the Enter, or one that could not tell, says nothing of it.
        assert_eq!(line.attach(Some(Some(lab("7:1"))), before), None);
        assert_eq!(line.attach(None, Instant::now()), None);
        assert!(line.holding());
        assert_eq!(line.attach(Some(Some(lab("7:1"))), Instant::now()), Some(answer("7:1", "me@lab-pc's password:", "hunter2")));
        assert!(!line.holding());

        // The look shows no ssh, or another computer's: wiped.
        let mut gone = Line::default();
        gone.feed_shown("hunter2\r", &asked, None);
        assert_eq!(gone.attach(Some(None), Instant::now()), None);
        assert!(!gone.holding());
        let mut elsewhere = Line::default();
        elsewhere.feed_shown("hunter2\r", &asked, None);
        assert_eq!(elsewhere.attach(Some(Some(Ssh { process: "8:1", host: Some("other"), address: Some("10.0.0.9") })), Instant::now()), None);
        assert!(!elsewhere.holding());

        // With no look at all, its time running out wipes it.
        let mut short = Line { hold: Some(Duration::from_millis(50)), ..Default::default() };
        short.feed_shown("hunter2\r", &asked, None);
        assert!(short.holding());
        let until = Instant::now() + Duration::from_secs(5);
        while short.holding() { assert!(Instant::now() < until, "still held"); std::thread::sleep(Duration::from_millis(20)); }
        assert_eq!(short.attach(Some(Some(lab("7:1"))), Instant::now()), None);
    }

    #[test]
    fn answers_are_kept_by_ssh_process_and_given_only_to_their_own_question() {
        let answer = |process: &str, question: &str, text: &str| Answer { process: process.into(), question: question.into(), text: text.into() };
        let typed = Typed::default();
        typed.remember(answer("1:1", "me@lab-pc's password:", "wrong"));
        typed.remember(answer("1:1", "me@lab-pc's password:", "hunter2"));
        typed.remember(answer("1:1", "jump@gate's password:", "open"));
        typed.remember(answer("2:1", "me@other's password:", "else"));
        assert_eq!(typed.answers("1:1"), vec![("me@lab-pc's password:".to_string(), "hunter2".to_string()), ("jump@gate's password:".to_string(), "open".to_string())]);

        let handed = handed(&typed.answers("1:1"));
        assert_eq!(answer_to(&handed, "me@lab-pc's password: ").as_deref(), Some("hunter2"));
        assert_eq!(answer_to(&handed, "jump@gate's password: ").as_deref(), Some("open"));
        assert_eq!(answer_to(&handed, "me@other's password: "), None);
        assert_eq!(answer_to(&handed, "Password: "), None);
        assert_eq!(answer_to("not json", "me@lab-pc's password: "), None);

        for at in 0..MOST_QUESTIONS + 2 { typed.remember(answer("3:1", &format!("u{at}@h's password:"), "x")); }
        assert_eq!(typed.answers("3:1").len(), MOST_QUESTIONS);

        // An ssh process that has ended takes what was typed to it with it.
        typed.keep_only(&["2:1".to_string(), "3:1".to_string()]);
        assert!(typed.answers("1:1").is_empty() && !typed.answers("2:1").is_empty());
        typed.forget("2:1");
        assert!(typed.answers("2:1").is_empty() && !typed.answers("3:1").is_empty());
        for at in 0..MOST_PROCESSES + 1 { typed.remember(answer(&format!("p{at}"), "u@h's password:", "x")); }
        assert!(typed.kept().len() <= MOST_PROCESSES, "it never grows past its limit");
    }
}
