//! What a person typed at their own ssh's question for a password or a key's passphrase, kept so the app's own
//! visit to that computer (to read what an agent's CLI has saved there) gets in the way their ssh did.
//!
//! Kept in memory only, under the ssh process it was typed to, and dropped when that process is gone or the
//! other computer refuses it once. It is never written anywhere, never sent to the interface, and given back
//! only to a question spelled exactly as the one it answered.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

const MOST_LINE: usize = 1024;
const MOST_QUESTIONS: usize = 4;
const MOST_PROCESSES: usize = 32;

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

#[derive(Default, PartialEq)]
enum Escape { #[default] None, Started, Csi, Ss3, Text, TextEscape }

/// One answer typed to one question of one ssh process.
#[derive(Debug, PartialEq)]
pub struct Answer { pub process: String, pub question: String, pub text: String }

/// What was typed into a terminal since its last Enter, as a program reading one hidden line receives it: the
/// keys that erase are followed, and what a terminal sends by itself (its answers, focus, a paste's brackets) is
/// left out. The line is cleared at every Enter and kept only when an ssh question is waiting for it.
#[derive(Default)]
pub struct Line { text: String, spoiled: bool, escape: Escape, asked: Option<(String, String)> }

impl Line {
    /// The ssh process `process` is showing `question`: the line the next Enter ends is its answer.
    pub fn ask(&mut self, process: String, question: String) { self.asked = Some((process, question)); }

    /// The question is about to be answered by the app itself, with a password saved for that computer.
    pub fn unask(&mut self) { self.asked = None; }

    /// Takes what was just sent to the terminal, and gives the answer when an Enter in it ended one.
    pub fn feed(&mut self, data: &str) -> Option<Answer> {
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
                    if let Some((process, question)) = self.asked.take() {
                        if usable && answer.is_none() { answer = Some(Answer { process, question, text: self.text.clone() }); }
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
