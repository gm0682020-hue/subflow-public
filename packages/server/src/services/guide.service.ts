import type { ConnectionGuideEntry, OsPlatform, SettingsService } from './settings.service.js';

export class GuideService {
  constructor(private readonly settingsService: SettingsService) {}

  listAll(): Record<OsPlatform, ConnectionGuideEntry> {
    return this.settingsService.getAll().connection_guides;
  }

  getForOs(os: OsPlatform): ConnectionGuideEntry {
    return this.settingsService.getAll().connection_guides[os];
  }
}
