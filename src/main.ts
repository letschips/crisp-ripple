import { App, ItemView, Notice, Plugin, PluginSettingTab, Setting, View } from "obsidian";
import { t } from "./i18n";
import { preserveUnreadableData, verifyDataWrite } from "./data-safety";
import { parseColor } from "./color";
import { AsciiField, FieldColors, FieldTuning } from "./field";
import { discoverVaultCrispLicenses, verifyLicenseCode } from "./license";
import { ActivationOutcome, LicenseController, LicenseResult } from "./license-controller";
import { rippleEntitled } from "./entitlement";
import {
  ColorMode,
  Shape,
  DEFAULT_VISUALS,
  RANGES,
  RippleSettings,
  VisualSettings,
  effectiveVisuals,
  isFreeShape,
  normalizeSettings,
  soundEnabled,
} from "./settings";
import { DropSound, type SoundKind } from "./sound";

const PLUGIN_ID = "crisp-ripple";
const HOST_CLASS = "crisp-ripple-host";
const CANVAS_CLASS = "crisp-ripple-canvas";
// Obsidian's empty-tab buttons are `button.empty-state-action`.
const EMPTY_STATE_CONTROLS = ".empty-state-action, button, a, input";
const AUTHOR_URL = "https://xhslink.cn/m/3MwtKu4822b";

// Pop-out windows can carry their own theme variables, so read the document the canvas lives in.
function readTheme(visuals: VisualSettings, doc: Document): { colors: FieldColors; font: string } {
  const style = (doc.defaultView ?? window).getComputedStyle(doc.body);
  const shark = visuals.shape === "shark";
  const base = parseColor(style.getPropertyValue(shark ? "--text-normal" : "--text-muted"), { r: 120, g: 120, b: 120 });
  // A transparent theme leaves no paper colour to read; fall back to the theme's own side, or dark windows get light-theme fish.
  const paperFallback = doc.body.classList?.contains("theme-dark") ? { r: 24, g: 24, b: 28 } : { r: 250, g: 250, b: 250 };
  const paper = shark ? parseColor(style.getPropertyValue("--background-primary"), paperFallback) : undefined;
  const fallback = { r: 80, g: 110, b: 230 };
  const accent =
    visuals.colorMode === "custom"
      ? parseColor(visuals.customColor, fallback)
      : parseColor(
          style.getPropertyValue(visuals.colorMode === "accent" ? "--interactive-accent" : "--color-blue"),
          fallback,
        );
  const family = style.getPropertyValue("--font-monospace").trim() || "monospace";
  return { colors: { base, accent, paper }, font: `12px ${family}` };
}

function tuningOf(visuals: VisualSettings): FieldTuning {
  return {
    speed: visuals.speed / 100,
    strength: visuals.strength / 100,
    density: visuals.density / 100,
    push: visuals.push / 100,
  };
}

class EmptyTabRipple {
  private readonly canvas: HTMLCanvasElement;
  private readonly field: AsciiField;
  private readonly observer: ResizeObserver;
  private readonly host: HTMLElement;
  private readonly motionQuery: MediaQueryList;
  private readonly hostWindow: Window;

  constructor(
    view: View,
    private readonly visuals: () => VisualSettings,
    private readonly onDrop: (pan: number) => void,
  ) {
    // The core "empty" view is an ItemView at runtime; its .view-content hosts the actions.
    const host = (view as ItemView).contentEl;
    this.host = host;
    host.addClass(HOST_CLASS);
    this.canvas = host.createEl("canvas", { cls: CANVAS_CLASS });
    this.canvas.setAttr("aria-hidden", "true");
    host.prepend(this.canvas);
    // Each window delivers media-query changes only while it renders, so listen on the canvas's own window.
    this.hostWindow = host.ownerDocument.defaultView ?? window;
    this.motionQuery = this.hostWindow.matchMedia("(prefers-reduced-motion: reduce)");
    this.motionQuery.addEventListener("change", this.onMotionChange);
    let field: AsciiField | undefined;
    let observer: ResizeObserver | undefined;
    try {
      const { colors, font } = readTheme(visuals(), host.ownerDocument);
      this.field = field = new AsciiField(this.canvas, colors, font, this.motionQuery.matches);
      field.setShape(visuals().shape);
      field.setTuning(tuningOf(visuals()));
      this.observer = observer = new ResizeObserver(() => this.syncSize());
      observer.observe(host);
      host.addEventListener("pointerdown", this.onPointerDown);
      host.addEventListener("pointermove", this.onPointerMove);
      host.addEventListener("pointerleave", this.onPointerLeave);
      this.syncSize();
    } catch (error) {
      // Leave the tab exactly as Obsidian made it.
      field?.destroy();
      observer?.disconnect();
      this.motionQuery.removeEventListener("change", this.onMotionChange);
      host.removeEventListener("pointerdown", this.onPointerDown);
      host.removeEventListener("pointermove", this.onPointerMove);
      host.removeEventListener("pointerleave", this.onPointerLeave);
      host.removeClass(HOST_CLASS);
      this.canvas.remove();
      throw error;
    }
  }

  /** False once the tab is gone or has moved to another window, where it must be rebuilt. */
  get attached(): boolean {
    return this.canvas.isConnected && this.host.ownerDocument.defaultView === this.hostWindow;
  }

  refresh(): void {
    const { colors, font } = readTheme(this.visuals(), this.host.ownerDocument);
    this.field.setColors(colors, font);
    this.field.setShape(this.visuals().shape);
    this.field.setTuning(tuningOf(this.visuals()));
    // A field that went idle with the background hidden restarts here once a setting can show it.
    this.syncSize();
  }

  destroy(): void {
    this.field.destroy();
    this.motionQuery.removeEventListener("change", this.onMotionChange);
    this.observer.disconnect();
    this.host.removeEventListener("pointerdown", this.onPointerDown);
    this.host.removeEventListener("pointermove", this.onPointerMove);
    this.host.removeEventListener("pointerleave", this.onPointerLeave);
    this.host.removeClass(HOST_CLASS);
    this.canvas.remove();
  }

  private syncSize(): void {
    const { width, height } = this.host.getBoundingClientRect();
    if (width < 1 || height < 1) {
      this.field.stop();
      return;
    }
    this.field.resize(width, height);
    this.field.start();
  }

  private onMotionChange = (event: MediaQueryListEvent): void => {
    this.field.setReducedMotion(event.matches);
    if (!event.matches) this.syncSize();
  };

  private onPointerMove = (event: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    this.field.setPointer(event.clientX - rect.left, event.clientY - rect.top);
  };

  private onPointerLeave = (): void => {
    this.field.clearPointer();
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    // The empty tab's own actions open a note or a dialog at once, so the ring would never be seen.
    const target = event.target as Element | null;
    if (target?.closest?.(EMPTY_STATE_CONTROLS)) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    this.field.addRipple(x, event.clientY - rect.top);
    // Pan the drop toward where it landed; kept narrow so it stays subtle.
    this.onDrop(((x / Math.max(1, rect.width)) * 2 - 1) * 0.6);
  };
}

async function checkRippleLicense(code: string, online: boolean): Promise<LicenseResult> {
  const result = await verifyLicenseCode(code, PLUGIN_ID, online ? undefined : { online: false });
  return { valid: result.valid, payload: result.payload, reason: result.reason };
}

export default class CrispRipplePlugin extends Plugin {
  private ripples = new Map<View, EmptyTabRipple>();
  private rippleSettings: RippleSettings = normalizeSettings(undefined);
  private readonly sound = new DropSound();
  private dataWriteBlocked = false;
  private unloaded = false;
  private saveQueue: Promise<unknown> = Promise.resolve();
  /** A queued save that has not started yet; later changes ride along with it. */
  private pendingSave: Promise<boolean> | null = null;
  private saveErrorShown = false;
  private settingTab: RippleSettingTab | null = null;
  private readonly licenseController = new LicenseController({
    // A module function, not a method: overriding a method on the plugin cannot feed it a fake result.
    verify: checkRippleLicense,
    discover: () => discoverVaultCrispLicenses(this.app, PLUGIN_ID),
    getCode: () => this.rippleSettings.licenseCode,
    persistCode: async (code) => {
      this.rippleSettings.licenseCode = code;
      return this.saveSettings();
    },
    onChange: () => {
      this.applyVisuals();
      this.settingTab?.refreshIfOpen();
    },
  }, this);

  /** Licence state as last verified; `licensed` also applies the expiry date at the moment of use. */
  get license(): LicenseResult {
    return this.licenseController.state;
  }

  /** For display; gates call rippleEntitled(plugin). */
  get licensed(): boolean {
    return rippleEntitled(this);
  }

  // Never overwrite a data.json that could not be read and could not be backed up either,
  // and never write from an instance that has already been unloaded.
  async saveData(data: unknown): Promise<void> {
    if (this.dataWriteBlocked || this.unloaded) return;
    await super.saveData(data);
  }

  async onload(): Promise<void> {
    const raw = await this.loadData();
    await this.protectUnreadableData(raw);
    this.rippleSettings = normalizeSettings(raw ?? {});
    // Startup stays local: only the embedded-key signature check, the online check runs later.
    await this.licenseController.loadLocal();

    // Paid features follow expiresAt even when Obsidian stays open past it.
    this.registerInterval(window.setInterval(() => this.licenseController.checkExpiry(), 60_000));

    this.settingTab = new RippleSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);
    this.addCommand({
      id: "toggle-sound",
      name: "Toggle water-drop sound",
      callback: async () => {
        if (!rippleEntitled(this)) {
          new Notice(t("Crisp Ripple：水滴音效需要激活后使用", "Crisp Ripple: the water-drop sound needs activation"));
          return;
        }
        this.rippleSettings.sound = !this.rippleSettings.sound;
        await this.saveSettings();
        new Notice(`Crisp Ripple sound ${this.rippleSettings.sound ? "on" : "off"}`);
        this.settingTab?.refreshIfOpen();
      },
    });
    this.app.workspace.onLayoutReady(() => {
      // Obsidian queues this callback; the plugin may have been disabled or reloaded before it runs.
      if (this.unloaded) return;
      this.sync();
      void this.licenseController.refreshInBackground().catch((error) => {
        console.debug("Crisp Ripple background license check failed", error);
      });
    });
    this.registerEvent(this.app.workspace.on("layout-change", () => this.sync()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.sync()));
    this.registerEvent(this.app.workspace.on("css-change", () => this.applyVisuals()));
  }

  onunload(): void {
    this.unloaded = true;
    this.licenseController.dispose();
    for (const ripple of this.ripples.values()) ripple.destroy();
    this.ripples.clear();
    this.sound.dispose();
  }

  get options(): RippleSettings {
    return this.rippleSettings;
  }

  /**
   * Saves in order and reads data.json back, because Obsidian's saveData() swallows write errors.
   * Resolves false (after one notice) when the write could not be confirmed.
   */
  saveSettings(): Promise<boolean> {
    // A dragged slider fires many changes; one save that has not started yet covers them all.
    if (this.pendingSave) return this.pendingSave;
    const operation = this.saveQueue.then(async () => {
      this.pendingSave = null;
      // Taken when the write starts, so it includes every change made while this save waited.
      const snapshot = JSON.parse(JSON.stringify(this.rippleSettings)) as RippleSettings;
      if (this.unloaded || this.dataWriteBlocked) return false;
      await this.saveData(snapshot);
      try {
        await verifyDataWrite(this.app.vault.adapter, `${this.manifest.dir}/data.json`, snapshot);
        this.saveErrorShown = false;
        return true;
      } catch (error) {
        console.debug("Crisp Ripple settings save failed", error);
        if (!this.saveErrorShown) {
          this.saveErrorShown = true;
          new Notice(
            t(
              "Crisp Ripple：设置没有写入磁盘，重启后会丢失。下次修改时会再试。",
              "Crisp Ripple: settings were not saved to disk and will be lost after a restart. It will try again on the next change.",
            ),
          );
        }
        return false;
      }
    });
    this.pendingSave = operation;
    this.saveQueue = operation.catch(() => false);
    return operation;
  }

  /** Re-applies colour and tuning to every open empty tab. */
  applyVisuals(): void {
    for (const ripple of this.ripples.values()) ripple.refresh();
  }

  async resetVisuals(): Promise<void> {
    Object.assign(this.rippleSettings, DEFAULT_VISUALS);
    await this.saveSettings();
    this.applyVisuals();
  }

  /** The contour and sand garden scenes drop a stone, the firefly scene chimes; the others keep the water drop. */
  private soundKind(): SoundKind {
    const shape = this.visuals().shape;
    return shape === "contour" || shape === "zen" ? "stone" : shape === "firefly" ? "chime" : "drop";
  }

  previewDrop(): void {
    if (!soundEnabled(this.rippleSettings, rippleEntitled(this))) return;
    this.sound.play({ pan: 0, seed: Math.random(), volume: this.rippleSettings.volume / 100, kind: this.soundKind() });
  }

  activate(code: string): Promise<ActivationOutcome> {
    return this.licenseController.activate(code);
  }

  clearLicense(): Promise<boolean> {
    return this.licenseController.clear();
  }

  // loadData() yields undefined when data.json exists but cannot be read; keep a copy before defaults take over.
  private async protectUnreadableData(raw: unknown): Promise<void> {
    if (raw !== undefined) return;
    const result = await preserveUnreadableData(this.app.vault.adapter, `${this.manifest.dir}/data.json`);
    if (result.state === "preserved") {
      new Notice(
        t(
          `Crisp Ripple 的设置文件无法读取，已备份为 ${result.backupPath.split("/").pop()} 并恢复默认设置。`,
          `Crisp Ripple: the settings file could not be read. It was backed up as ${result.backupPath.split("/").pop()} and defaults were restored.`,
        ),
        12000,
      );
    } else if (result.state === "failed") {
      this.dataWriteBlocked = true;
      console.error("Crisp Ripple could not back up unreadable data.json", result.error);
      new Notice(
        t(
          "Crisp Ripple 的设置文件无法读取，也无法备份。为保护原文件，本次运行不会保存设置。",
          "Crisp Ripple: the settings file could not be read or backed up. To protect the original file, settings will not be saved this session.",
        ),
        0,
      );
    }
  }

  private visuals = (): VisualSettings => effectiveVisuals(this.rippleSettings, rippleEntitled(this));

  private playDrop = (pan: number): void => {
    if (!soundEnabled(this.rippleSettings, rippleEntitled(this))) return;
    this.sound.play({ pan, seed: Math.random(), volume: this.rippleSettings.volume / 100, kind: this.soundKind() });
  };

  /** Shows or removes the field on every empty tab; not tied to the licence. */
  async setBackground(on: boolean): Promise<void> {
    this.rippleSettings.background = on;
    this.sync();
    await this.saveSettings();
  }

  private sync(): void {
    if (this.unloaded) return;
    const views = new Set<View>();
    // With the background off no tab gets a canvas, so nothing draws or listens.
    if (this.rippleSettings.background) {
      for (const leaf of this.app.workspace.getLeavesOfType("empty")) views.add(leaf.view);
    }
    for (const [view, ripple] of this.ripples) {
      if (!views.has(view) || !ripple.attached) {
        ripple.destroy();
        this.ripples.delete(view);
      }
    }
    for (const view of views) {
      if (this.ripples.has(view)) continue;
      // One tab that cannot host a canvas must not keep the others from getting theirs.
      try {
        this.ripples.set(view, new EmptyTabRipple(view, this.visuals, this.playDrop));
      } catch (error) {
        console.debug("Crisp Ripple could not decorate an empty tab", error);
      }
    }
  }
}

class RippleSettingTab extends PluginSettingTab {
  private licenseDraft = "";
  private checking = false;

  private redrawOnBlur = false;

  constructor(app: App, private readonly plugin: CrispRipplePlugin) {
    super(app, plugin);
  }

  /**
   * For changes that arrive on their own (a background licence check, the expiry timer, a command).
   * A closed tab is rebuilt when it opens; an open one waits until the user leaves the field they are typing in,
   * since rebuilding would throw away the focused input.
   */
  refreshIfOpen(): void {
    const { containerEl } = this;
    if (!containerEl.isConnected) return;
    // Not `instanceof HTMLElement`: a pop-out window's settings live in another realm.
    const active = containerEl.ownerDocument?.activeElement;
    if (active && typeof active.matches === "function" && containerEl.contains(active) && active.matches("input, textarea")) {
      if (this.redrawOnBlur) return;
      this.redrawOnBlur = true;
      active.addEventListener("focusout", () => {
        this.redrawOnBlur = false;
        this.refreshIfOpen();
      }, { once: true });
      return;
    }
    this.display();
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const settings = this.plugin.options;
    const licensed = rippleEntitled(this.plugin);

    const brandHeader = containerEl.createDiv({ cls: "crisp-brand-header" });
    brandHeader.createEl("h2", { text: "Crisp Ripple" });
    containerEl.createEl("p", { text: t("点一下，泛起涟漪", "Click once, make ripples"), cls: "crisp-brand-slogan" });
    this.renderLicense(containerEl);

    new Setting(containerEl).setName(t("背景", "Background")).setHeading();
    new Setting(containerEl)
      .setName(t("显示字符背景", "Show character background"))
      .setDesc(
        t(
          "关闭后，空标签页恢复 Obsidian 原样，不再显示字符背景和波纹。",
          "When off, the empty tab looks like stock Obsidian, with no character background or ripples.",
        ),
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.background).onChange(async (value) => {
          await this.plugin.setBackground(value);
        }),
      );

    new Setting(containerEl).setName(t("声音", "Sound")).setHeading();
    if (!licensed) this.lockedNote(containerEl, t("水滴音效需要激活后使用。", "The water-drop sound needs activation."));

    new Setting(containerEl)
      .setName(t("点击音效", "Click sound"))
      .setDesc(t("在空标签页点击时播放水滴落水的声音。", "Play a water-drop sound when you click on the empty tab."))
      .setDisabled(!licensed)
      .addToggle((toggle) =>
        toggle
          .setValue(licensed && settings.sound)
          .setDisabled(!licensed)
          .onChange(async (value) => {
            settings.sound = value;
            await this.plugin.saveSettings();
            this.display();
          }),
      );

    const soundOn = licensed && settings.sound;
    new Setting(containerEl)
      .setName(t("音量", "Volume"))
      .setDesc(t("100% 为默认音量。", "100% is the default volume."))
      .setDisabled(!soundOn)
      .addSlider((slider) =>
        slider
          .setLimits(RANGES.volume[0], RANGES.volume[1], 10)
          .setValue(settings.volume)
          .setDynamicTooltip()
          .setDisabled(!soundOn)
          .onChange(async (value) => {
            settings.volume = value;
            await this.plugin.saveSettings();
          }),
      )
      .addButton((button) =>
        button
          .setButtonText(t("试听", "Preview"))
          .setDisabled(!soundOn)
          .onClick(() => this.plugin.previewDrop()),
      );

    new Setting(containerEl).setName(t("波纹外观", "Ripple appearance")).setHeading();
    if (!licensed) this.lockedNote(containerEl, t(
        "字符和 ASCII 鲨鱼可直接使用。其余形态和外观调节需要激活。",
        "Glyphs and the ASCII shark are free to use. Other shapes and appearance options need activation.",
      ));

    // Preview at once; the save reads data.json back and can lag behind a dragged slider.
    const save = async (): Promise<void> => {
      this.plugin.applyVisuals();
      await this.plugin.saveSettings();
    };

    new Setting(containerEl)
      .setName(t("形态", "Shape"))
      .setDesc(t("空标签页的背景效果。", "Background effect on the empty tab."))
      .addDropdown((dropdown) => {
        const options: [Shape, string][] = licensed
          ? [
              ["glyph", t("字符", "Glyphs")],
              ["dot", t("圆点", "Dots")],
              ["contour", t("等高线", "Contours")],
              ["firefly", t("萤火虫", "Fireflies")],
              ["zen", t("砂石庭院", "Zen garden")],
              ["shark", t("ASCII 鲨鱼", "ASCII shark")],
            ]
          : [
              ["glyph", t("字符", "Glyphs")],
              ["shark", t("ASCII 鲨鱼", "ASCII shark")],
            ];
        for (const [value, label] of options) dropdown.addOption(value, label);
        const shown = licensed || isFreeShape(settings.shape) ? settings.shape : DEFAULT_VISUALS.shape;
        dropdown.setValue(shown).onChange(async (value) => {
          settings.shape = value as Shape;
          await save();
        });
      });

    new Setting(containerEl)
      .setName(t("波纹颜色", "Ripple color"))
      .setDesc(
        t(
          "默认跟随主题的蓝色；也可以用主题强调色，或自己选一个颜色。",
          "Follows the theme blue by default. You can also use the theme accent color or pick your own.",
        ),
      )
      .setDisabled(!licensed)
      .addDropdown((dropdown) =>
        dropdown
          .addOption("blue", t("主题蓝色", "Theme blue"))
          .addOption("accent", t("主题强调色", "Theme accent"))
          .addOption("custom", t("自定义", "Custom"))
          .setValue(licensed ? settings.colorMode : DEFAULT_VISUALS.colorMode)
          .setDisabled(!licensed)
          .onChange(async (value) => {
            settings.colorMode = value as ColorMode;
            await save();
            this.display();
          }),
      );

    if (licensed && settings.colorMode === "custom") {
      new Setting(containerEl).setName(t("自定义颜色", "Custom color")).addColorPicker((picker) =>
        picker.setValue(settings.customColor).onChange(async (value) => {
          settings.customColor = value;
          await save();
        }),
      );
    }

    this.addPercentSlider(t("波纹速度", "Ripple speed"), t("波纹扩散和消失的快慢。", "How fast ripples spread and fade."), "speed", licensed, save);
    this.addPercentSlider(t("波纹浓淡", "Ripple intensity"), t("点击后那一圈波纹的深浅。", "How strong the ripple from a click looks."), "strength", licensed, save);
    this.addPercentSlider(
      t("背景浓淡", "Background intensity"),
      t("平时缓慢漂移的背景字符的深浅，0% 为隐藏。", "How strong the slowly drifting background characters look. 0% hides them."), "density", licensed, save);
    this.addPercentSlider(
      t("推开力度", "Push strength"),
      t(
        "指针经过时把字符推开、点击时冲击波把字符推开的力度，0% 为不移动。",
        "How strongly characters are pushed away by the pointer and by the shockwave from a click. 0% means no movement.",
      ), "push", licensed, save);

    new Setting(containerEl).setDisabled(!licensed).addButton((button) =>
      button
        .setButtonText(t("恢复默认外观", "Reset appearance"))
        .setDisabled(!licensed)
        .onClick(async () => {
          await this.plugin.resetVisuals();
          this.display();
        }),
    );

    this.renderAbout(containerEl);
  }

  private renderLicense(containerEl: HTMLElement): void {
    new Setting(containerEl).setName(t("软件授权与激活", "License")).setHeading();
    const license = this.plugin.license;
    const status = new Setting(containerEl).setName(t("激活状态", "License status"));
    if (rippleEntitled(this.plugin)) {
      const payload = license.payload;
      const user = payload?.userName || t("Crisp 用户", "Crisp user");
      const expiry = payload?.expiresAt ? t(`到期时间：${String(payload.expiresAt).split("T")[0]}`, `Expires: ${String(payload.expiresAt).split("T")[0]}`)
        : t("永久授权", "Permanent license");
      status.setDesc(t(`已激活（授权用户：${user} · ${expiry}）`, `Activated (licensed to ${user} · ${expiry})`));
      status.addButton((button) =>
        button
          .setButtonText(t("清除授权", "Deactivate"))
          .setWarning()
          .onClick(async () => {
            const saved = await this.plugin.clearLicense();
            this.licenseDraft = "";
            new Notice(
              saved
                ? t("已清除授权信息", "License cleared")
                : t(
                    "本次运行已清除授权，但没能写入设置文件：重启后授权会恢复。",
                    "License cleared for this session, but the settings file could not be written. It will return after a restart.",
                  ),
              saved ? undefined : 0,
            );
            this.display();
          }),
      );
    } else {
      status.setDesc(
        license.reason
          ? t(`未激活：${license.reason}`, `Not activated: ${license.reason}`)
          : t(
              "未激活。背景字符、指针推开和默认波纹可以直接使用；水滴音效和外观调节需要激活。",
              "Not activated. The character background, pointer push and the default ripple work without a license. The water-drop sound and appearance options need activation.",
            ),
      );
    }

    if (rippleEntitled(this.plugin)) return;
    new Setting(containerEl)
      .setName(t("授权码", "License key"))
      .setDesc(
        t(
          "支持 Crisp Suite 全家桶或单款授权码。启动时会自动继承库内其他 Crisp 插件的授权。",
          "Works with a Crisp Suite or single-plugin license key. On startup, the license from other Crisp plugins in this vault is picked up automatically.",
        ),
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder(t("粘贴 Crisp 授权码…", "Paste your Crisp license key…"))
          .setValue(this.licenseDraft)
          .onChange((value) => {
            this.licenseDraft = value.trim();
          });
      })
      .addButton((button) =>
        button
          .setButtonText(this.checking ? t("验证中…", "Verifying…") : t("激活", "Activate"))
          .setCta()
          .setDisabled(this.checking)
          .onClick(async () => {
            // Only what the box shows: a stale saved code would otherwise be resent behind an empty field.
            const code = this.licenseDraft;
            if (!code) {
              new Notice(t("请先输入授权码", "Enter a license key first"));
              return;
            }
            this.checking = true;
            this.display();
            try {
              const { result, applied, saved } = await this.plugin.activate(code);
              if (!applied) return;
              if (!result.valid) {
                new Notice(t(`激活未通过：${result.reason || "未知原因"}`, `Activation failed: ${result.reason || "unknown reason"}`));
                return;
              }
              this.licenseDraft = "";
              new Notice(
                saved
                  ? t(
                      `Crisp Ripple 激活成功，欢迎使用，${result.payload?.userName || "Crisp 用户"}`,
                      `Crisp Ripple activated. Welcome, ${result.payload?.userName || "Crisp user"}`,
                    )
                  : t(
                      "授权验证通过，但没能写入设置文件：本次可以使用，重启后需要重新激活。",
                      "License verified, but the settings file could not be written. It works for now, but you will need to activate again after a restart.",
                    ),
                saved ? 4000 : 0,
              );
            } finally {
              this.checking = false;
              this.display();
            }
          }),
      );
  }

  private lockedNote(containerEl: HTMLElement, text: string): void {
    containerEl.createDiv({ cls: "crisp-ripple-locked setting-item-description", text });
  }

  private renderAbout(containerEl: HTMLElement): void {
    const card = containerEl.createDiv({ cls: "crisp-ripple-about" });
    card.createDiv({ cls: "crisp-ripple-about__title", text: t(`关于 Crisp Ripple ${this.plugin.manifest.version}`, `About Crisp Ripple ${this.plugin.manifest.version}`) });
    card.createDiv({ cls: "crisp-ripple-about__description", text: t(
        "让空标签页泛起一圈字符波纹，指针经过时字符会被推开。",
        "Ripples of characters spread across the empty tab, and the pointer pushes them aside.",
      ) });
    const byline = card.createEl("p", { cls: "crisp-ripple-about__author" });
    byline.createSpan({ text: t("作者：", "Author: ") });
    const link = byline.createEl("a", { cls: "crisp-ripple-about__author-link", text: t("小红书 letschips", "letschips on Xiaohongshu"), href: AUTHOR_URL });
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }

  private addPercentSlider(
    name: string,
    desc: string,
    key: "speed" | "strength" | "density" | "push",
    licensed: boolean,
    save: () => Promise<void>,
  ): void {
    const settings = this.plugin.options;
    const [min, max] = RANGES[key];
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(`${desc}${t("100% 为默认。", " 100% is the default.")}`)
      .setDisabled(!licensed)
      .addSlider((slider) =>
        slider
          .setLimits(min, max, 10)
          .setValue(licensed ? settings[key] : DEFAULT_VISUALS[key])
          .setDynamicTooltip()
          .setDisabled(!licensed)
          .onChange(async (value) => {
            settings[key] = value;
            await save();
          }),
      );
  }
}
