
#ifndef content_renderer_PlatformEventHandler_h
#define content_renderer_PlatformEventHandler_h

#include "src/runtime/engine/common/common.h"
#include <string>
#include <optional>
#include "third_party/blink/public/common/input/web_keyboard_event.h"
#include "third_party/blink/public/common/input/web_input_event.h"
#include "third_party/blink/public/platform/web_vector.h"
#include "third_party/blink/public/web/web_draggable_region.h"

#include "third_party/blink/public/mojom/input/touch_event.mojom-blink.h"
#include "third_party/blink/public/mojom/input/input_handler.mojom.h"
#include "third_party/blink/public/mojom/input/input_handler.mojom-blink.h"

#include "mojo/public/cpp/bindings/remote.h"
#include "mojo/public/cpp/bindings/receiver.h"
#include "ui/gfx/geometry/point.h"
#include "ui/gfx/geometry/point_f.h"
#include "ui/gfx/geometry/rect.h"
#include "base/timer/timer.h"
#include "ui/events/types/scroll_types.h"
#include <windows.h>

namespace blink {
class WebViewImpl;
class WebWidget;
class WebTouchEvent;
class WebTouchPoint;
}

namespace content {

class RenderWidgetHostImpl;

// class TouchEmulator {
// public:
//     TouchEmulator(blink::WebWidget* webWidget);
//
//     void handleMouseDown(HWND hWnd, blink::WebTouchEvent* touchEvent, blink::WebTouchPoint* touchPoint);
//     void handleMouseUp(HWND hWnd, blink::WebTouchEvent* touchEvent, blink::WebTouchPoint* touchPoint);
//     void handleMouseMove(HWND hWnd, blink::WebTouchEvent* touchEvent, blink::WebTouchPoint* touchPoint);
//
// private:
//     void gestureShowPressTimer(blink::TimerBase*);
//     void gestureLongPressTimer(blink::TimerBase*);
//
//     blink::WebWidget* m_webWidget;
//
//     blink::Timer<TouchEmulator> m_gestureShowPressTimer;
//     blink::Timer<TouchEmulator> m_gestureLongPressTimer;
//     bool m_isLongPress; // ������Ϊtrue��ֱ��̧����ָ
//     bool m_isPressState;
//     bool m_isScrollState;
//
//     gfx::Point m_lastTouchDownPoint;
//     bool m_isValidLastTouchDownPoint;
// };

class PlatformEventHandler : public blink::mojom::blink::WidgetInputHandlerHost {
public:
    PlatformEventHandler(int64_t webviewid, blink::WebWidget* webWidget, blink::WebViewImpl* webViewImpl);
    ~PlatformEventHandler();
    void destroy();

    // WidgetInputHandlerHost
    void SetTouchActionFromMain(::cc::TouchAction touch_action) override
    {
        printFuncName(__FUNCTION__, false, false);
    }
    void SetPanAction(blink::mojom::blink::PanAction pan_action) override
    {
        printFuncName(__FUNCTION__, false, false);
    }
    void DidOverscroll(blink::mojom::blink::DidOverscrollParamsPtr params) override
    {
        printFuncName(__FUNCTION__, false, false);
    }
    void DidStartScrollingViewport() override
    {
        printFuncName(__FUNCTION__, false, false);
    }
    void ImeCancelComposition() override
    {
        printFuncName(__FUNCTION__, false, false);
    }
    void ImeCompositionRangeChanged(const ::gfx::Range& range, 
        const std::optional<WTF::Vector<::gfx::Rect>>& character_bounds, const std::optional<WTF::Vector<::gfx::Rect>>& line_bounds) override
    {
        printFuncName(__FUNCTION__, false, false);
    }
    void SetMouseCapture(bool capture) override
    {
        printFuncName(__FUNCTION__, false, false);
    }
    void RequestMouseLock(
        bool from_user_gesture, bool unadjusted_movement, blink::mojom::blink::WidgetInputHandlerHost::RequestMouseLockCallback callback) override
    {
        // No native pointer-lock controller is installed. Complete the
        // permission request instead of trapping or leaving Blink waiting.
        std::move(callback).Run(blink::mojom::blink::PointerLockResult::kPermissionDenied,
            mojo::NullRemote());
    }

    void SetAutoscrollSelectionActiveInMainFrame(bool autoscroll_selection) override {}
    //----

    static blink::WebKeyboardEvent buildKeyboardEvent(blink::WebInputEvent::Type type,
        UINT message, WPARAM wParam, LPARAM lParam, unsigned int flags
#if defined(_WIN32)
        , HKL keyboardLayout = nullptr
#endif
    );

    struct MouseEvtInfo {
        bool isNeedSetFocus;
        bool isWillDestroy;
        blink::WebVector<blink::WebDraggableRegion> draggableRegion;
        RenderWidgetHostImpl* renderWidgetHost = nullptr;
        int modifiers = 0;
        std::optional<gfx::PointF> screenPosition;
    };
    LRESULT fireMouseEvent(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam, const MouseEvtInfo& info, BOOL* bHandle);
    LRESULT fireWheelEvent(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam);
    void fireWheelEvent(int x, int y, float wheelDeltaX, float wheelDeltaY, int modifiers,
        std::optional<gfx::PointF> screenPosition = std::nullopt);
    void firePreciseWheelEvent(int x, int y, float deltaX, float deltaY, int modifiers,
        std::optional<gfx::PointF> screenPosition);
#if defined(_WIN32)
    void fireTouchPointer(blink::WebInputEvent::Type type, int id, gfx::PointF physicalPoint,
        gfx::PointF screenPoint, gfx::PointF physicalRadius, float pressure,
        float deviceScale, base::TimeTicks timestamp);
#endif
    void fireCaptureChangedEvent(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam);
    void fireTouchEvent(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam);
    void fireRealTouchEvent(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam);
    void fireRealTouchEventTest(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam);

    void checkMouseLeave();

    bool fireMouseUpEventIfNeeded(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam, const MouseEvtInfo& info, BOOL* bHandle);
    void buildMousePosInfo(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam, bool* handle, gfx::Point* pos,
        gfx::PointF* globalPos, const std::optional<gfx::PointF>& screenPosition);

    void setIsDraggableNodeMousedown();

    void setTouchSimulateEnabled(bool b)
    {
        m_enableTouchSimulate = b;
    }
    void setSystemTouchEnabled(bool b)
    {
        m_enableSystemTouch = b;
    }

    void setHwndRenderOffset(const gfx::Point& offset)
    {
        m_offset = offset;
    }
    gfx::Point getHwndRenderOffset() const
    {
        return m_offset;
    }

    void setDispatchDirectlyToWidget()
    {
        m_isDispatchDirectlyToWidget = true;
    }

    static bool isDraggableRegionNcHitTest(HWND hWnd, const gfx::Point& pos, const blink::WebVector<blink::WebDraggableRegion>& draggableRegion);

    void fireInputEventToCompositingThread(const blink::WebInputEvent& evt,
        WTF::Vector<blink::mojom::blink::EditCommandPtr> commands = {});
    enum ImeCompositioHandleType {
        kImeCompositioHandleTypeStart,
        kImeCompositioHandleTypeCom,
        kImeCompositioHandleTypeEnd,
        kImeCompositioHandleTypeChar,
    };
    void fireImeComposition(ImeCompositioHandleType type, WCHAR c);
    void fireImeText(const std::u16string& text, bool committed);

private:
    void fireWheelEventOnCompositorThread(int x, int y, float wheelTicksX, float wheelTicksY,
        float deltaX, float deltaY, int modifiers, ui::ScrollGranularity deltaUnits, bool precise = false,
        std::optional<gfx::PointF> screenPosition = std::nullopt);

#if defined(_WIN32)
    class WindowsTouchInput;
    std::unique_ptr<WindowsTouchInput> m_windowsTouchInput;
#endif
    friend class RenderWidgetHostImpl;

    bool m_isDraggableRegionNcHitTest;
    bool m_postMouseLeave;
    bool m_isAlert;
    bool m_isDraggableNodeMousedown;
    bool m_isLeftMousedown;
    int64_t m_webviewid;
    int64_t m_lastTimeMouseDown;
    gfx::Point m_offset;
    gfx::Point m_lastPosMouseDown;
    gfx::Point m_lastPosMouseMove;
    UINT m_lastMouseDownButton;
    UINT m_activeMouseButton;
    int m_lastMouseDownClickCount;
    int m_activeMouseClickCount;
    gfx::Rect m_lastPosForDrag;
    blink::WebViewImpl* m_webViewImpl;
    blink::WebWidget* m_webWidget;
    bool m_enableTouchSimulate;
    bool m_enableSystemTouch;

    bool m_isDispatchDirectlyToWidget = false;

    base::Lock m_lock;

    //TouchEmulator m_touchEmulator;

    gfx::PointF m_lastTouchDownPoint;
    bool m_isValidLastTouchDownPoint;

    std::vector<WCHAR> m_imeTextCache;

    HWND m_hWnd;
    std::unique_ptr<base::RepeatingTimer> m_checkMouseLeaveTimer;

    mojo::Remote<::blink::mojom::blink::WidgetInputHandler> m_blinkWidgetInputHandler;
    mojo::Receiver<::blink::mojom::blink::WidgetInputHandlerHost> m_hostReceiver { this };

    base::WeakPtrFactory<PlatformEventHandler> m_weakPtr { this };
};

} // content

#endif // content_renderer_PlatformEventHandler_h