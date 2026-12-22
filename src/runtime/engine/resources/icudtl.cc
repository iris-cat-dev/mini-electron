// Windows links the same Chromium ICU package as macOS. Provide ICU's data
// symbol directly so Node and Blink can both use it before renderer startup.
#include "third_party/icu/source/common/unicode/utypes.h"

extern "C" {
alignas(16) extern const unsigned char U_ICUDATA_ENTRY_POINT[] = {
#embed "../../../../third_party/icu/common/icudtl.dat"
};
}
