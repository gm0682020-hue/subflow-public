import type { HappAppEntry, OsPlatform, SettingsService } from './settings.service.js';

export class AppDeliveryService {
  constructor(private readonly settingsService: SettingsService) {}

  listAll(): Record<OsPlatform, HappAppEntry> {
    return this.settingsService.getAll().happ_apps;
  }

  getForOs(os: OsPlatform): HappAppEntry {
    return this.settingsService.getAll().happ_apps[os];
  }
}
