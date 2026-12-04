#include "fonts.h"
#include "log.h"

#include <string.h>

#define FONT_TAG "FONT"

static MicaFonts s_fonts;
static bool s_loaded = false;

void fonts_init(void) {
  if (s_loaded) {
    return;
  }
  memset(&s_fonts, 0, sizeof(s_fonts));
  s_fonts.zh_18 = fonts_load_custom_font(resource_get_handle(RESOURCE_ID_FONT_MICA_ZH_18));
  s_fonts.title_en = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  s_fonts.body_en = fonts_get_system_font(FONT_KEY_GOTHIC_18);
  s_fonts.small_en = fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  s_fonts.channel_hero = fonts_get_system_font(FONT_KEY_BITHAM_30_BLACK);
  s_loaded = true;
  MICA_LOG_D(FONT_TAG, "loaded custom zh18=%d", s_fonts.zh_18 != NULL);
}

void fonts_deinit(void) {
  if (!s_loaded) {
    return;
  }
  if (s_fonts.zh_18) {
    fonts_unload_custom_font(s_fonts.zh_18);
    s_fonts.zh_18 = NULL;
  }
  s_loaded = false;
}

const MicaFonts *fonts_get(void) {
  return &s_fonts;
}
