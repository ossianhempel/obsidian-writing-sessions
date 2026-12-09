import { editorInfoField, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, setIcon, Setting, TFile, type App } from 'obsidian';
import { activeSession, applyCredit, claimGoalCelebration, claimOpenSession, countingSession, dailyCounts, endExpiredSession, initialData, mergeData, nextWritingCutoff, parseData, sameShared, sessionCounts, writingDay, type Data, type Mode } from './model';
import { trackingExtension } from './tracking';
import { writeQueue } from './storage';
import { restoreOwnership, saveDocument } from './ownership';

type SessionState = 'idle' | 'counting' | 'paused';
const DEVICE_KEY = 'writing-sessions-device';

const SESSION_UI: Record<SessionState, { icon: 'play' | 'pause'; action: string; aria: string; title: string }> = {
  idle: { icon: 'play', action: 'Start writing session', aria: 'Not counting.', title: 'Not counting' },
  counting: { icon: 'pause', action: 'Pause writing session', aria: 'Counting.', title: 'Counting active' },
  paused: { icon: 'play', action: 'Resume writing session', aria: 'Paused.', title: 'Session paused' },
};

export default class WritingSessions extends Plugin {
  data: Data = initialData();
  // Identifies this computer. Obsidian keeps local storage per computer, so
  // Sync never copies it, unlike data.json.
  device!: string;
  private saveQueued = false;
  private savedModified?: number;
  private statusBar!: HTMLElement;
  private quickAction!: HTMLButtonElement;
  private quickActionIcon?: 'play' | 'pause';
  private status!: HTMLButtonElement;
  private statusLabel!: HTMLSpanElement;
  private listeners = new Set<() => void>();
  private controls?: SessionModal;
  private saveFailed = false;
  private celebrating = false;
  private announcement!: HTMLDivElement;
  private cutoffTimer?: number;

  async onload(): Promise<void> {
    await writeQueue(this.app).pending;
    try { this.data = parseData(await this.loadData()); }
    catch (error) { new Notice(String(error), 0); throw error; }
    const device: unknown = this.app.loadLocalStorage(DEVICE_KEY);
    this.device = typeof device === 'string' && device ? device : crypto.randomUUID();
    if (this.device !== device) this.app.saveLocalStorage(DEVICE_KEY, this.device);
    this.statusBar = this.addStatusBarItem();
    this.statusBar.addClass('writing-sessions-bar');
    this.quickAction = this.statusBar.createEl('button', { cls: 'writing-sessions-quick-toggle', attr: { type: 'button' } });
    this.status = this.statusBar.createEl('button', { cls: 'writing-sessions-status', attr: { type: 'button' } });
    this.status.createSpan({ cls: 'writing-sessions-indicator', attr: { 'aria-hidden': 'true' } });
    this.statusLabel = this.status.createSpan({ cls: 'writing-sessions-label' });
    this.announcement = this.statusBar.createDiv({ cls: 'writing-sessions-announcement', attr: { role: 'status', 'aria-atomic': 'true' } });
    if (claimOpenSession(this.data, this.device)) this.changed();
    this.expireSession();
    this.registerDomEvent(this.quickAction, 'click', () => this.toggleSession());
    this.registerDomEvent(this.status, 'click', () => this.openControls());
    this.addCommand({ id: 'start-session', name: 'Start writing session', checkCallback: checking => {
      this.expireSession();
      if (this.active()) return false;
      if (!checking) this.startSession();
      return true;
    } });
    this.addCommand({ id: 'end-session', name: 'End writing session', checkCallback: checking => {
      this.expireSession();
      if (!this.active()) return false;
      if (!checking) this.endSession();
      return true;
    } });
    this.addCommand({ id: 'pause-session', name: 'Pause writing session', checkCallback: checking => {
      this.expireSession();
      if (!countingSession(this.data, this.device)) return false;
      if (!checking) this.setPaused(true);
      return true;
    } });
    this.addCommand({ id: 'resume-session', name: 'Resume writing session', checkCallback: checking => {
      this.expireSession();
      if (!this.active()?.paused) return false;
      if (!checking) this.setPaused(false);
      return true;
    } });
    this.addCommand({ id: 'open-controls', name: 'Open session controls and history', callback: () => this.openControls() });
    this.addCommand({ id: 'toggle-counting-mode', name: 'Toggle words added / net change', callback: () => {
      this.setMode(this.data.mode === 'added' ? 'net' : 'added');
    } });
    const restored = await restoreOwnership(this.data.ownership, async path => {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return undefined;
      const view = this.app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view instanceof MarkdownView && leaf.view.file === file)?.view;
      // Open editors can be newer than disk during Obsidian's save debounce.
      return { key: file, text: view instanceof MarkdownView ? view.editor.getValue() : await this.app.vault.read(file) };
    });
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      let renamed = false;
      for (const path of Object.keys(this.data.ownership)) {
        if (path !== oldPath && !path.startsWith(`${oldPath}/`)) continue;
        this.data.ownership[file.path + path.slice(oldPath.length)] = this.data.ownership[path];
        delete this.data.ownership[path];
        renamed = true;
      }
      if (renamed) this.changed();
    }));
    this.registerEditorExtension(trackingExtension(() => {
      // Timers may be delayed while the computer sleeps. Expire before deciding
      // whether this editor transaction belongs to an active session.
      this.expireSession();
      const session = countingSession(this.data, this.device);
      return session ? { sessionId: session.id, day: writingDay(new Date()) } : undefined;
    }, credit => {
      if (!credit.added && !credit.net) return;
      const day = writingDay(new Date());
      const previousCount = dailyCounts(this.data, day)[this.data.mode];
      applyCredit(this.data, credit);
      if (credit.day === day && claimGoalCelebration(this.data, day, previousCount)) this.celebrate();
    }, state => state.field(editorInfoField, false)?.file ?? undefined, {
      initial: restored,
      commit: (key, snapshot) => {
        if (key instanceof TFile) {
          if (snapshot.marks.length) this.data.ownership[key.path] = saveDocument(snapshot);
          else delete this.data.ownership[key.path];
        }
        this.changed();
      },
    }));
    this.registerInterval(window.setInterval(() => this.checkClock(), 30_000));
    this.registerDomEvent(window, 'focus', () => this.checkClock());
    this.registerDomEvent(document, 'visibilitychange', () => this.checkClock());
    this.register(() => window.clearTimeout(this.cutoffTimer));
    this.addSettingTab(new WritingSettings(this.app, this));
    this.checkClock();
  }

  onunload(): void { this.controls?.close(); }

  startSession(): void {
    this.expireSession();
    if (this.active()) return;
    this.data.sessions.push({ id: crypto.randomUUID(), startedAt: new Date().toISOString(), endedAt: null, device: this.device, days: {} });
    this.changed();
  }
  endSession(): void {
    this.expireSession();
    const session = this.active();
    if (!session) return;
    session.endedAt = new Date().toISOString();
    this.changed();
  }
  setPaused(paused: boolean): void {
    this.expireSession();
    const session = this.active();
    if (!session || !!session.paused === paused) return;
    session.paused = paused;
    this.changed();
  }
  toggleSession(): void {
    this.expireSession();
    const session = this.active();
    if (session) this.setPaused(!session.paused);
    else this.startSession();
  }
  active() { return activeSession(this.data, this.device); }
  setMode(mode: Mode): void { this.data.mode = mode; this.settingsChanged(); }
  setTarget(target: number): void { this.data.target = target; this.settingsChanged(); }
  setCelebrateGoal(enabled: boolean): void { this.data.celebrateGoal = enabled; this.settingsChanged(); }
  private settingsChanged(): void { this.data.settingsChangedAt = new Date().toISOString(); this.changed(); }
  // Obsidian calls this when data.json changes on disk, such as when Obsidian
  // Sync brings in another computer's sessions.
  async onExternalSettingsChange(): Promise<void> {
    const queue = writeQueue(this.app);
    queue.pending = queue.pending.then(async () => {
      const saved = await this.readSaved();
      if (!saved) return;
      this.data = mergeData(this.data, saved, this.device);
      if (!this.expireSession()) {
        // Write back only what the other computer is missing.
        if (sameShared(this.data, saved)) this.refresh();
        else this.changed();
      }
    }).catch((error: unknown) => console.error('Writing Sessions: could not merge synced data', error));
    await queue.pending;
  }
  // Obsidian does not always report an external data.json change, so also
  // compare the file's modified time on focus and every 30 seconds.
  private async checkSaved(): Promise<void> {
    const modified = await this.savedFileModified();
    if (modified === undefined || modified === this.savedModified) return;
    this.savedModified = modified;
    await this.onExternalSettingsChange();
  }
  private async savedFileModified(): Promise<number | undefined> {
    try { return (await this.app.vault.adapter.stat(`${this.manifest.dir}/data.json`))?.mtime; }
    catch { return undefined; }
  }
  private async readSaved(): Promise<Data | undefined> {
    try { return parseData(await this.loadData()); }
    catch (error) {
      // A partly synced or damaged file is replaced by this computer's data.
      console.warn('Writing Sessions: ignoring unreadable saved data', error);
      return undefined;
    }
  }
  openControls(): void {
    this.expireSession();
    this.controls?.close();
    this.controls = new SessionModal(this.app, this);
    this.controls.open();
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private expireSession(): boolean {
    if (!endExpiredSession(this.data, new Date(), this.device)) return false;
    this.changed();
    return true;
  }
  private checkClock(): void {
    void this.checkSaved();
    if (!this.expireSession()) this.refresh();
    window.clearTimeout(this.cutoffTimer);
    const now = new Date();
    this.cutoffTimer = window.setTimeout(() => this.checkClock(), nextWritingCutoff(now).getTime() - now.getTime());
  }
  private changed(): void {
    this.refresh();
    // Serialize writes so a slower earlier save can never overwrite a newer
    // session or count. One queued save covers every change made before it runs.
    if (this.saveQueued) return;
    this.saveQueued = true;
    const queue = writeQueue(this.app);
    queue.pending = queue.pending.then(async () => {
      this.saveQueued = false;
      // Merge first: Sync may have written another computer's sessions after
      // the last change notice reached this one.
      const saved = await this.readSaved();
      if (saved) this.data = mergeData(this.data, saved, this.device);
      // Copy synchronously after the merge, so totals and ownership describe one state.
      await this.saveData(structuredClone(this.data));
      this.savedModified = await this.savedFileModified();
      if (this.saveFailed) { this.saveFailed = false; this.refresh(); }
    }).catch((error: unknown) => {
      if (!this.saveFailed) new Notice('Writing Sessions could not save progress. Check vault permissions and free disk space.', 0);
      this.saveFailed = true;
      console.error('Writing Sessions: save failed', error);
      this.refresh();
    });
  }
  private refresh(): void {
    const mode = this.data.mode;
    const session = this.active();
    const state: SessionState = session ? (session.paused ? 'paused' : 'counting') : 'idle';
    const ui = SESSION_UI[state];
    const today = dailyCounts(this.data, writingDay(new Date()))[mode];
    const label = mode === 'added' ? 'words added' : 'net words';
    const reached = today >= this.data.target;
    const text = `${this.celebrating ? 'Daily goal reached! · ' : ''}${session ? `${session.paused ? 'Paused' : 'Session'}: ${sessionCounts(session)[mode]}` : 'Start writing'} · ${reached ? '✓ ' : ''}Today: ${today} / ${this.data.target}${mode === 'net' ? ' net' : ''}${this.saveFailed ? ' · Not saved' : ''}`;
    this.statusBar.dataset.sessionState = state;
    if (this.quickActionIcon !== ui.icon) {
      this.quickActionIcon = ui.icon;
      setIcon(this.quickAction, ui.icon);
      this.quickAction.querySelector('svg')?.setAttribute('aria-hidden', 'true');
    }
    this.quickAction.setAttribute('aria-label', ui.action);
    this.quickAction.title = ui.action;
    this.status.toggleClass('is-goal-reached', reached);
    this.statusLabel.setText(text);
    this.status.setAttribute('aria-label', `Writing Sessions. ${ui.aria} ${reached ? 'Daily goal reached. ' : ''}${label}. ${text}. Open controls and history.`);
    this.status.title = `${ui.title} · ${label}. Writing day resets at 04:00. Click for controls and history.`;
    for (const listener of this.listeners) listener();
  }

  private celebrate(): void {
    this.celebrating = true;
    this.status.addClass('writing-sessions-celebrate');
    this.announcement.setText(`Daily goal reached. ${this.data.target} ${this.data.mode === 'added' ? 'words added' : 'net words'} today.`);
    const win = this.status.ownerDocument.defaultView!;
    const timer = win.setTimeout(() => {
      this.celebrating = false;
      this.status.removeClass('writing-sessions-celebrate');
      this.announcement.setText('');
      this.refresh();
    }, 2200);
    this.register(() => win.clearTimeout(timer));
  }
}

class WritingSettings extends PluginSettingTab {
  constructor(app: App, private tracker: WritingSessions) { super(app, tracker); }
  display(): void {
    this.containerEl.empty();
    new Setting(this.containerEl).setName('Daily word cue').setDesc('A small reason to sit down and write. Progress continues beyond this number.')
      .addText(input => {
        input.inputEl.setAttribute('aria-label', 'Daily word cue');
        input.setValue(String(this.tracker.data.target)).onChange(value => {
        const target = Number(value);
        if (Number.isSafeInteger(target) && target > 0) this.tracker.setTarget(target);
        });
      });
    new Setting(this.containerEl).setName('Counting mode').setDesc('Both counts are saved. Switching changes the display, including history.')
      .addDropdown(input => {
        input.selectEl.setAttribute('aria-label', 'Counting mode');
        input.addOption('added', 'Words added').addOption('net', 'Net change').setValue(this.tracker.data.mode)
          .onChange(value => this.tracker.setMode(value as Mode));
      });
    new Setting(this.containerEl).setName('Celebrate daily goal').setDesc('Briefly celebrate in the status bar, once per writing day. Respects Reduce Motion.')
      .addToggle(input => {
        input.toggleEl.setAttribute('aria-label', 'Celebrate daily goal');
        input.setValue(this.tracker.data.celebrateGoal).onChange(enabled => this.tracker.setCelebrateGoal(enabled));
      });
    this.containerEl.createEl('p', { text: 'Words added subtracts words you delete from the current session, while deleting older text leaves it unchanged. Paste, drag and drop, and background changes earn no credit. The writing day starts at 04:00 local time.' });
    this.containerEl.createEl('p', { text: 'Word ownership survives restarts for unchanged notes. Notes changed outside Obsidian become baseline; saved totals are kept.' });
  }
}

class SessionModal extends Modal {
  private unsubscribe?: () => void;
  constructor(app: App, private tracker: WritingSessions) { super(app); }
  onOpen(): void {
    this.setTitle('Writing sessions');
    this.contentEl.addClass('writing-sessions-modal');
    const summary = this.contentEl.createDiv({ cls: 'writing-sessions-summary' });
    const action = new Setting(this.contentEl).setName('Current session');
    action.addButton(button => {
      button.setCta().onClick(() => this.tracker.toggleSession());
      this.subscribe(() => {
        const session = this.tracker.active();
        button.setButtonText(session ? session.paused ? 'Resume session' : 'Pause session' : 'Start session');
      });
    });
    action.addButton(button => {
      button.onClick(() => this.tracker.endSession());
      this.subscribe(() => { button.buttonEl.hidden = !this.tracker.active(); });
      button.setButtonText('End session');
    });
    new Setting(this.contentEl).setName('Show').addDropdown(input => {
      input.selectEl.setAttribute('aria-label', 'Counting mode');
      input.addOption('added', 'Words added').addOption('net', 'Net change').setValue(this.tracker.data.mode)
        .onChange(value => this.tracker.setMode(value as Mode));
      this.subscribe(() => input.setValue(this.tracker.data.mode));
    });
    this.contentEl.createEl('p', { cls: 'writing-sessions-hint', text: 'Pause to write without adding to this session. Resume to continue the same session. Words added counts new words that remain from this session. Deleting older text leaves it unchanged. Paste earns no new credit; cut and paste transfers existing credit. Net change includes all manual pastes and deletions. Undo reverses changes; redo restores them.' });
    const history = this.contentEl.createDiv({ cls: 'writing-sessions-history' });
    this.subscribe(() => {
      const { data } = this.tracker;
      const session = this.tracker.active();
      const day = writingDay(new Date());
      summary.empty();
      const today = dailyCounts(data, day)[data.mode];
      summary.createEl('p', { cls: 'writing-sessions-today', text: `${today} / ${data.target} ${data.mode === 'added' ? 'words added' : 'net words'} today` });
      const progress = summary.createEl('progress', { attr: { max: String(data.target), value: String(Math.max(0, today)), 'aria-label': 'Daily writing progress' } });
      progress.setAttribute('aria-valuetext', `${today} of ${data.target} words`);
      summary.createEl('p', { text: session ? `${session.paused ? 'Paused session' : 'This session'}: ${sessionCounts(session)[data.mode]} words · Started ${new Date(session.startedAt).toLocaleString()}` : 'Start a session when you sit down to write.' });
      summary.createEl('small', { text: `Writing day ${day} · Resets at 04:00 local time` });
      history.empty();
      history.createEl('h3', { text: 'Daily history' });
      const days = [...new Set(data.sessions.flatMap(item => Object.keys(item.days)))].sort().reverse();
      if (!days.length) history.createEl('p', { text: 'Your writing will appear here after you start a session.' });
      for (const date of days) {
        const counts = dailyCounts(data, date);
        history.createEl('p', { text: `${date} · ${counts[data.mode]} ${data.mode === 'added' ? 'words added' : 'net words'}` });
      }
      history.createEl('h3', { text: 'Sessions' });
      for (const item of [...data.sessions].reverse()) {
        const row = history.createDiv({ cls: 'writing-sessions-history-row' });
        row.createEl('strong', { text: `${sessionCounts(item)[data.mode]} ${data.mode === 'added' ? 'words added' : 'net words'}` });
        row.createEl('span', { text: new Date(item.startedAt).toLocaleString() });
        const elsewhere = item.device !== undefined && item.device !== this.tracker.device;
        row.createEl('small', { text: item.endedAt ? `Ended ${new Date(item.endedAt).toLocaleString()}` : elsewhere ? 'Open on another computer' : item.paused ? 'Paused' : 'In progress' });
      }
    });
  }
  private subscribe(listener: () => void): void {
    const previous = this.unsubscribe;
    const remove = this.tracker.subscribe(listener);
    this.unsubscribe = () => { previous?.(); remove(); };
    listener();
  }
  onClose(): void { this.unsubscribe?.(); this.contentEl.empty(); }
}
