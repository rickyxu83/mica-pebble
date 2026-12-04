#pragma once

typedef void (*MicaMenuBriefHandler)(void);

void menu_window_push(MicaMenuBriefHandler on_brief);
