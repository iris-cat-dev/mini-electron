
#ifndef MINI_ELECTRON_ENGINE_BROWSER_WEB_VIEW_HOST_H_
#define MINI_ELECTRON_ENGINE_BROWSER_WEB_VIEW_HOST_H_

#include "build/build_config.h"
#include "src/runtime/engine/viz/viz_service.h"
#include "src/runtime/engine/viz/viz_host.h"
#include "src/runtime/engine/browser/page_nav_controller.h"
#include "ui/gfx/native_widget_types.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/base/cursor/cursor.h"
#if BUILDFLAG(IS_MAC) || BUILDFLAG(IS_WIN)
#include "ui/display/types/display_constants.h"
#endif
#include "src/runtime/engine/public/engine_api.h"
#include "src/runtime/engine/bindings/callback_registry.h"
#include "src/runtime/network/loader/page_net_extra_data.h"
#include "third_party/blink/public/web/web_draggable_region.h"
#include "third_party/blink/public/common/input/web_input_event.h"
#include "third_party/blink/public/mojom/input/input_handler.mojom-blink.h"
#include "third_party/blink/public/mojom/page/widget.mojom-blink.h"
#include "v8.h"
#include <memory>
#include <functional>
#include <utility>
#include <optional>

namespace blink {
class WebNavigationControl;
class WebViewImpl;
class WebView;
class WebKeyboardEvent;
}

namespace mini_electron::engine {
class JsValueBridge;
void* getWindowScreenshotSync(void* webview);
}

namespace content {

class RenderWidgetHostImpl;
class WebLocalFrameClientImpl;
class PlatformEventHandler;
class OffscreenWindowUpdater;
class JsValueBridge;

const uint32_t kUnusedColor = 0xFFA8456B;

class WebViewHost {
public:
    WebViewHost(bool isPopup, COLORREF backgroundColor = 0xffffffff,
        bool isTransparent = false, bool initiallyVisible = true);
    ~WebViewHost();
    bool preDestroyOnUiThread();
    void preDestroyOnBlinkThread();

    void setHostWnd(HWND hWnd);
    HWND getHostWnd() const
    {
        return m_hWnd;
    }
    void setAutoDrawToHwnd(bool b)
    {
        m_isAutoDrawToHwnd = b;
    }
    bool getIsAutoDrawToHwnd() const
    {
        return m_isAutoDrawToHwnd;
    }

    int64_t getId() const
    {
        return m_id;
    }
    mini_electron_web_view getWebviewHandle() const
    {
        return (mini_electron_web_view)m_id;
    }
    blink::WebFrame* getMainFrame() const;

    void initializeCompositorInBlinkThread(/*gfx::AcceleratedWidget hwnd*/ bool isTransparent);
    void createWebWindowInUiThread(mini_electron_window_type type, HWND parent, int x, int y, int width, int height);

    void onPaintUpdatedInUiThread(const HDC hdc, int x, int y, int cx, int cy);
    void onFramePublishedInUiThread();

    void setIsMouseKeyMessageEnable(bool b)
    {
        m_enableMouseKeyMessage = b;
    }

    void setShow(int nCmdShow /*, bool isActivate*/);
    bool setWindowTitle(const std::string& title);
    const std::string& getWindowTitle() const
    {
        return m_windowTitle;
    }
    const std::string& getUrl() const
    {
        return m_url;
    }

    void setIsTransparent(bool b);
    bool isTransparent() const
    {
        return m_isTransparent;
    }
    void setContextMenuEnable(bool b);
    bool isContextMenuEnable() const
    {
        return m_isContextMenuEnable;
    }

#ifndef _WIN32
    void setNcHittestPadding(int ncHittestPadding)
    {
        m_ncHittestPadding = ncHittestPadding;
    }
#endif
    void setZoomFactor(float factor);
    float getZoomFactor() const;
    bool hasSetZoomFactor() const
    {
        return m_hasSetZoomFactor;
    }
    void propagatedZoomFactor();

    blink::WebView* createWebWindowOrViewInBlinkThread(blink::WebView* opener, blink::WebFrame* openerWebFrame, bool isWebWindowMode, bool isTransparent);
    void createWebWindowImplInUiThread(HWND parent, DWORD style, DWORD styleEx, int x, int y, int width, int height);
    void initPopupWidgetModeInBlinkThread(mini_electron_web_view parentWebviewId, ::mojo::PendingAssociatedReceiver<::blink::mojom::blink::PopupWidgetHost> popupHost,
        ::mojo::PendingAssociatedReceiver<::blink::mojom::blink::WidgetHost> blinkWidgetHost,
        ::mojo::PendingAssociatedRemote<::blink::mojom::blink::Widget> blinkWidget);

    void loadUrl(const char* urlStr);
    bool loadHTMLString(const std::string& html, const std::string& baseUrl);
    void reload(bool force);

    void setBackgroundColor(COLORREF c);
    COLORREF getBackgroundColor() const
    {
        return m_backgroundColor;
    }
    void navigateBackForwardSoon(int offset);
    int historyBackListCount() const;
    int historyForwardListCount() const;
    void navigateToIndex(int index);
    bool canGoForward() const;
    bool canGoBack() const;

    bool hasDispatchWillCommitProvisionalLoad() const
    {
        return m_hasDispatchWillCommitProvisionalLoad;
    }
    void resetState()
    {
        m_hasDispatchWillCommitProvisionalLoad = false;
    } // ��url load��ʱ������

    mini_electron::engine::JsValueBridge* runJsOnBlinkThreadImpl(
        mini_electron_web_frame_handle frameId, int worldId, std::string* scriptString, BOOL isInClosure, mini_electron_run_js_callback callback, void* param);

    LRESULT fireWheelEventOnUiThread(UINT message, WPARAM wParam, LPARAM lParam);
    void onWheelEvent(int x, int y, int deltaX, int deltaY, unsigned int flags,
        std::optional<gfx::PointF> screenPosition = std::nullopt);
    void onPreciseWheelEvent(int x, int y, float deltaX, float deltaY, int modifiers,
        std::optional<gfx::PointF> screenPosition);
    void onMouseMessage(unsigned int message, int x, int y, unsigned int flags,
        std::optional<gfx::PointF> screenPosition = std::nullopt);
#if defined(_WIN32)
    void onTouchPointer(blink::WebInputEvent::Type type, int id, gfx::PointF physicalPoint,
        gfx::PointF screenPoint, gfx::PointF physicalRadius, float pressure,
        float deviceScale, base::TimeTicks timestamp);
#endif
    bool onKeyUp(unsigned int virtualKeyCode, unsigned int flags, BOOL isSystemKey);
    bool onKeyDown(unsigned int virtualKeyCode, unsigned int flags, BOOL isSystemKey);
    bool onKeyPress(unsigned int virtualKeyCode, unsigned int flags, BOOL isSystemKey);
    void onKeyboardEvent(const blink::WebKeyboardEvent& event,
        WTF::Vector<blink::mojom::blink::EditCommandPtr> commands = {});

    enum ImeCompositioType {
        kImeCompositioTypeStart,
        kImeCompositioTypeCom,
        kImeCompositioTypeEnd,
        kImeCompositioTypeChar
    };
    void onImeComposition(ImeCompositioType type, WCHAR c);
    void onImeText(const std::u16string& text, bool committed);

    // Blink-thread notifications, including selection geometry-only changes
    // (scroll/layout), for native text clients that cache renderer state.
    void setTextInputStateCallback(std::function<void()> callback)
    {
        m_textInputStateCallback = std::move(callback);
    }
    void notifyTextInputStateChanged()
    {
        if (m_textInputStateCallback)
            m_textInputStateCallback();
    }

    bool setCursorInfoTypeByCache();
    void setCursor(const ::ui::Cursor& cursor);
    void setCursorChangedCallback(std::function<void(const ::ui::Cursor&)> callback)
    {
        m_cursorChangedCallback = std::move(callback);
    }
    void setCaretPos(const gfx::Point& pos);
    gfx::Point getCaretPos() const;

    void setOffset(int x, int y)
    {
        m_offset.x = x;
        m_offset.y = y;
    }
    POINT getOffset() const
    {
        return m_offset;
    }

    void setFocus();
    void killFocus();
    void setVisibility(bool visible);

    void debugShowDomNode();

    bool isWebWindowMode() const
    {
        return m_isWebWindowMode;
    }

    void onDidCreateScriptContext(v8::Local<v8::Context>, int32_t worldId, const blink::LocalFrameToken& token);
    void onWillReleaseScriptContext(v8::Local<v8::Context>, int32_t worldId, const blink::LocalFrameToken& token);

    mini_electron::engine::CallbackClosure& getClosure()
    {
        return m_closure;
    }

    void setCookieJarFullPath(const char* path);
    void setLocalStorageFullPath(const char* path);
    base::FilePath getLocalStorageDir();
    base::FilePath getDownloadDirPath();

    void onResize(int w, int h, bool needSetHostWnd);
    void setDeviceScaleFactor(float device_scale_factor);
    void setScreenRects(const gfx::Rect& widget_screen_rect,
        const gfx::Rect& window_screen_rect);
#if BUILDFLAG(IS_MAC) || BUILDFLAG(IS_WIN)
    // Blink-thread only; retained until compositor initialization if necessary.
    // Windows stores an HMONITOR reinterpreted as int64_t.
    void setVSyncDisplayId(int64_t display_id);
#endif
    LRESULT onNcHittest(LPARAM lParam);

    void didCommitProvisionalLoad(blink::WebLocalFrame* frame, const blink::WebHistoryItem& history, blink::WebHistoryCommitType type, bool isSameDocument);

    blink::WebHistoryItem historyItemForNewChildFrame(blink::WebFrame* frame);

    void dispatchUrlCheanged(const std::string& url);

    ::blink::WebView* getWebView() const;

    HDC getViewDC();
    void unlockViewDC();

    void onAllocatedSharedMemory(const gfx::Size& pixelSize, HDC dibDC, void* lock);
    void onAllocatedBitmapMemory(const gfx::Size& pixelSize, void* surface, unsigned char* bitmap, void* lock, std::shared_ptr<void> owner);

    void setSessionStorageNamespaceId(const std::string& sessionStorageNamespaceId)
    {
        m_sessionStorageNamespaceId = sessionStorageNamespaceId;
    }

    void bindGtkWindow(void* rootWindow, void* drawingArea, bool isGl, DWORD style, DWORD styleEx, int width, int height);

    scoped_refptr<mini_electron::PageNetExtraData> getPageNetExtraData();
    mini_electron::WebCookieJarImpl* getWebCookieJarImpl();
    std::string getCookie();
    void setCookie(const std::string& ck);

    std::map<std::string, void*>& getUserKeyValues()
    {
        return m_userKeyValues;
    }
    void setUserKeyValue(const char* key, void* value);
    void* getUserKeyValue(const char* key) const;

    SIZE getClientSizeLocked();
    int getCursorInfoType() const; // { return m_cursorInfoType; }
    WebLocalFrameClientImpl* getFrameClient() const
    {
        return m_frameClient;
    }

    void setProxy(const mini_electron_proxy* proxy);
    const mini_electron_proxy* getProxy() const;

    void setSetLanguage(const std::string& lang);
    std::string getSetLanguage() const;

    void draggableRegionsChanged(blink::WebVector<blink::WebDraggableRegion> regions);

private:
    friend class RenderWidgetHostImpl;
    friend class OffscreenWindowUpdater;
    friend class WebLocalFrameClientImpl;
    void destroy();

    void handlePopup(UINT message);

    void setDefaultPreferences(blink::WebViewImpl* webWiew);
    blink::WebView* initializeViewInBlinkThread(blink::WebView* opener, blink::WebFrame* openerWebFrame);

    void setClientSizeLocked(int w, int h);

    friend class LocalFrameHostImpl;

    static LRESULT CALLBACK windowProc(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam);
    LRESULT windowProcImpl(HWND hWnd, UINT message, WPARAM wParam, LPARAM lParam);

    void onPaint(HWND hWnd, WPARAM wParam);

    void updataBlinkSize();

    void delayDoMouseMsgInCompositorThread();
    bool isDraggableRegionNcHitTest(HWND hWnd);
#if defined(_WIN32)
    bool doDraggableRegionNcHitTest(HWND hWnd, int x, int y);
#endif

    int64_t m_id;

    std::string m_sessionStorageNamespaceId;
    HWND m_hWnd = nullptr;
    std::unique_ptr<VizService> m_service;
    std::unique_ptr<VizHost> m_host;
#if BUILDFLAG(IS_MAC) || BUILDFLAG(IS_WIN)
    int64_t m_vsyncDisplayId = display::kInvalidDisplayId;
#endif
    std::unique_ptr<RenderWidgetHostImpl> m_renderWidgetHostImpl;
    std::unique_ptr<PlatformEventHandler> m_platformEventHandler;
    gfx::Rect m_widgetScreenRect;
    gfx::Rect m_windowScreenRect;

    WebLocalFrameClientImpl* m_frameClient = nullptr;

    mini_electron::engine::CallbackClosure m_closure;

    bool m_isPopup = false;
    bool m_hasDispatchWillCommitProvisionalLoad = false;
    bool m_isTransparent = false;
    bool m_isContextMenuEnable = true;
    bool m_isShow = false;
    bool m_isWebWindowMode = false;
    bool m_isPopupWidgetMode = false;
    bool m_isEnableNode = false;
    bool m_isAutoDrawToHwnd = true;
    bool m_pageVisible = true;
    //int m_cursorInfoType = 0;
    bool m_isCursorInfoTypeAsynGetting = false;
    bool m_isCursorInfoTypeAsynChanged = false;

    //CRITICAL_SECTION m_memoryCanvasLock;
    base::Lock* m_memoryCanvasLock = nullptr;
    int m_memoryCanvasLockCount = 0;

#if defined(OS_WIN)
    HBITMAP m_memoryBMP = nullptr;
    COLORREF* m_bits = nullptr;
#else
    SkBitmap* m_bitmap = nullptr;
#endif
    gfx::Size m_bitmapByteSize;
    unsigned char* m_bitmapByte = nullptr;
    void* m_surface = nullptr;
    std::shared_ptr<void> m_bitmapOwner;
    SkCanvas* m_memoryCanvas = nullptr;
    friend void* mini_electron::engine::getWindowScreenshotSync(void* webview);

    COLORREF m_backgroundColor = 0xffffffff;
    bool m_hasBackgroundColor = false;

    gfx::Point m_caretPos;
    std::function<void()> m_textInputStateCallback;

    CRITICAL_SECTION m_mouseMsgQueueLock;
    struct MouseMsg {
        MouseMsg(const MouseMsg& other) = default;

        MouseMsg(unsigned int message, int x, int y, unsigned int flags,
            std::optional<gfx::PointF> screenPosition)
            : message(message), x(x), y(y), flags(flags), screenPosition(screenPosition)
        {
        }
        unsigned int message;
        int x;
        int y;
        unsigned int flags;
        std::optional<gfx::PointF> screenPosition;
    };
    std::list<MouseMsg*> m_mouseMsgQueue;

    std::vector<mini_electron_rect*> m_dirtyRect;
    mutable CRITICAL_SECTION m_dirtyRectLock;

    mutable CRITICAL_SECTION m_clientSizeLock;
    SIZE m_clientSize;
    SIZE m_clientSizeCache = {};
    float m_clientScaleCache = 0.f;
    bool m_clientSizeDirty = true;
    bool m_clientResizeRepaintDirty = true;
    bool m_isAsynResizing = false;
    bool m_updataBlinkSizeAsyn = false;

    bool m_isLayerWindow = false;
    POINT m_offset;
    blink::WebVector<blink::WebDraggableRegion> m_draggableRegion;
    bool m_enableMouseKeyMessage = true;
    float m_zoomFactor = 1.0f;
    float m_pendingDeviceScaleFactor = 0.f;
    bool m_hasSetZoomFactor = false;
    std::optional<std::string> m_pendingLanguage;

    bool m_isInNotClient = false; // �Ƿ��ڷǿͻ���

    long m_navigateIndex = 0;

    ::ui::Cursor m_cursor;
    std::function<void(const ::ui::Cursor&)> m_cursorChangedCallback;

    enum PageState { kPageInited, kPageDestroying, kPageDestroyed };
    PageState getState() const
    {
        return m_state;
    }

    PageState m_state = kPageInited;

#ifndef _WIN32
    int m_ncHittestPadding = 0;
#endif
    std::string m_windowTitle;
    std::string m_title;
    std::string m_url;

    std::map<std::string, void*> m_userKeyValues;
    mutable CRITICAL_SECTION m_userKeyValuesLock;

    long m_createWebViewRequestCount;

    blink::Persistent<content::PageNavController> m_navigationController;

    scoped_refptr<mini_electron::PageNetExtraData> m_pageNetExtraData;
};

}

#endif  