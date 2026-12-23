
#include "src/runtime/network/loader/single_request_url_loader.h"

#include "src/runtime/engine/common/thread_call.h"
#include "services/network/public/mojom/url_response_head.mojom.h"
#include "third_party/blink/renderer/platform/weborigin/security_origin.h"
#include "third_party/blink/public/platform/web_url_response.h"
#include "third_party/blink/public/platform/web_http_header_visitor.h"
#include "third_party/blink/public/platform/web_url_error.h"

#include "base/functional/callback_helpers.h"
#include "net/base/net_errors.h"
#include "net/url_request/redirect_util.h"
#include "base/strings/string_number_conversions.h"
#include <windows.h>

namespace mini_electron {

network::mojom::URLResponseHeadPtr convertWebURLResponseToHttpResponseHeaders(const blink::WebURLResponse& response);

SingleRequestURLLoader::SingleRequestURLLoader(
    scoped_refptr<base::SingleThreadTaskRunner> freezableTaskRunnerHandle,
    scoped_refptr<base::SingleThreadTaskRunner> unfreezableTaskRunnerHandle,
    base::WaitableEvent* terminateSyncLoadEvent,
    scoped_refptr<WebURLRequestExtraDataWrap> extraData)
{
    m_extraData = extraData;
    m_loader = std::make_unique<WebURLLoaderImplCurl>(freezableTaskRunnerHandle,
        unfreezableTaskRunnerHandle, terminateSyncLoadEvent, m_extraData->mbwebviewId,
        m_extraData->frameId, m_extraData->parentFrameId, m_extraData->isMainFrame,
        m_extraData->documentToken);
}

SingleRequestURLLoader::~SingleRequestURLLoader()
{
}

void SingleRequestURLLoader::startLoader(bool isSync, const network::ResourceRequest& request,
    mojo::PendingReceiver<network::mojom::URLLoader> receiver,
    mojo::PendingRemote<network::mojom::URLLoaderClient> client)
{
    m_urlLoadClient.Bind(std::move(client));
    m_receiver.Bind(std::move(receiver));
    m_receiver.set_disconnect_handler(base::BindOnce(&SingleRequestURLLoader::disconnect, base::Unretained(this)));
    m_urlLoadClient.set_disconnect_handler(base::BindOnce(&SingleRequestURLLoader::disconnect, base::Unretained(this)));
    m_request = std::make_unique<network::ResourceRequest>(request);
    m_loader->SetAutoFollowRedirects(false);
    // Synchronous callers pump Mojo endpoints; the transport remains asynchronous
    // so that FollowRedirect and cancellation can still be served.
    startRequest();
}

void SingleRequestURLLoader::startRequest()
{
    m_loader->LoadAsynchronouslyEx(std::make_unique<network::ResourceRequest>(*m_request),
        scoped_refptr<const blink::SecurityOrigin>(), true, nullptr, nullptr, m_extraData, this);
    m_loader->SetPriority(m_request->priority, m_intraPriority);
    m_loader->PauseReadingBody(m_bodyPaused);
}

bool SingleRequestURLLoader::WillFollowRedirect(const blink::WebURL& new_url, const net::SiteForCookies& new_site_for_cookies, const blink::WebString& new_referrer,
    network::mojom::ReferrerPolicy new_referrer_policy, const blink::WebString& new_method, const blink::WebURLResponse& passed_redirect_response,
    bool& report_raw_headers, std::vector<std::string>* removed_headers, net::HttpRequestHeaders& modified_headers, bool insecure_scheme_was_upgraded)
{
    if (m_completed)
        return false;
    if (++m_redirectCount > 20) {
        complete(network::URLLoaderCompletionStatus(net::ERR_TOO_MANY_REDIRECTS));
        return false;
    }
    auto response = convertWebURLResponseToHttpResponseHeaders(passed_redirect_response);
    m_pendingRedirect = net::RedirectInfo::ComputeRedirectInfo(m_request->method, m_request->url,
        m_request->site_for_cookies,
        m_request->update_first_party_url_on_redirect ? net::RedirectInfo::FirstPartyURLPolicy::UPDATE_URL_ON_REDIRECT
                                                    : net::RedirectInfo::FirstPartyURLPolicy::NEVER_CHANGE_URL,
        m_request->referrer_policy, m_request->referrer.spec(), passed_redirect_response.HttpStatusCode(),
        GURL(new_url.GetString().Utf8(), new_url.GetParsed(), new_url.IsValid()),
        net::RedirectUtil::GetReferrerPolicyHeader(response->headers.get()), insecure_scheme_was_upgraded);
    m_urlLoadClient->OnReceiveRedirect(*m_pendingRedirect, std::move(response));
    // The backend cancels this leg without connecting to the destination.
    return false;
}

void SingleRequestURLLoader::DidSendData(uint64_t bytes_sent, uint64_t total_bytes_to_be_sent)
{
    if (!m_completed && m_urlLoadClient)
        m_urlLoadClient->OnUploadProgress(bytes_sent, total_bytes_to_be_sent, base::DoNothing());
}

class HeadersVisitor : public blink::WebHTTPHeaderVisitor {
public:
    HeadersVisitor(net::HttpResponseHeaders::Builder* builder) 
    {
        m_builder = builder;
    }
    ~HeadersVisitor() override
    {
    }

    void VisitHeader(const blink::WebString& name, const blink::WebString& value) override
    {

        String nameLow = ((String)name).LowerASCII();
        std::unique_ptr<std::string> nameUtf8(new std::string(nameLow.Utf8()));
        if (*nameUtf8 == "set-cookie" || *nameUtf8 == "set-cookie2" || *nameUtf8 == "clear-site-data")
            return;

        std::unique_ptr<std::string> vauleUtf8(new std::string(value.Utf8()));
        m_builder->AddHeader(std::string_view(*(nameUtf8.get())), std::string_view(*(vauleUtf8.get())));

        m_cache.push_back(std::move(nameUtf8));
        m_cache.push_back(std::move(vauleUtf8));
    }

private:
    std::vector<std::unique_ptr<std::string>> m_cache;
    net::HttpResponseHeaders::Builder* m_builder;
};

network::mojom::URLResponseHeadPtr convertWebURLResponseToHttpResponseHeaders(const blink::WebURLResponse& response)
{
    network::mojom::URLResponseHeadPtr responseHead = network::mojom::URLResponseHead::New();
//     scoped_refptr<net::HttpResponseHeaders> headers;
//         base::MakeRefCounted<net::HttpResponseHeaders>(
//             net::HttpUtil::AssembleRawHeaders(raw_headers));

    uint16_t major = 1; uint16_t minor = 0;
    blink::WebURLResponse::HTTPVersion version = response.HttpVersion();
    if (blink::WebURLResponse::HTTPVersion::kHTTPVersion_1_1 == version) {
        major = 1; 
        minor = 1;
    } else if (blink::WebURLResponse::HTTPVersion::kHTTPVersion_0_9 == version) {
        major = 0;
        minor = 9;
    } else if (blink::WebURLResponse::HTTPVersion::kHTTPVersion_1_0 == version) {
        major = 1;
        minor = 0;
    } else if (blink::WebURLResponse::HTTPVersion::kHTTPVersion_2_0 == version) {
        major = 2;
        minor = 0;
    }
    net::HttpVersion ver(major, minor);
    blink::WebString statusTxt = response.HttpStatusText();
    std::string statusText = base::NumberToString(response.HttpStatusCode());
    statusText += " ";
    statusText += statusTxt.Utf8();
    net::HttpResponseHeaders::Builder builder(ver, std::string_view(statusText));

    HeadersVisitor headersVisitor(&builder);
    response.VisitHttpHeaderFields(&headersVisitor);
    responseHead->headers = builder.Build();
    responseHead->response_type = response.GetType();

    responseHead->mime_type = response.MimeType().Utf8();
    //responseHead->charset = response.MimeType().Utf8();
    responseHead->content_length = response.ExpectedContentLength();
    // encoded_data_length(-1)
    // encoded_body_length()
        
    return responseHead;
}

void SingleRequestURLLoader::DidReceiveResponse(
    const blink::WebURLResponse& response, 
    absl::variant<mojo::ScopedDataPipeConsumerHandle, SegmentedBuffer> responseBodyConsumerVar, 
    std::optional<mojo_base::BigBuffer> cachedMetadata)
{
    CHECK(m_didReceiveResponseCount == 0);
    m_didReceiveResponseCount++;
    mojo::ScopedDataPipeConsumerHandle* responseBodyConsumer = absl::get_if<mojo::ScopedDataPipeConsumerHandle>(&responseBodyConsumerVar);
    CHECK(responseBodyConsumer);

//     responseHead->headers = base::MakeRefCounted<net::HttpResponseHeaders>(
//         net::HttpUtil::AssembleRawHeaders(headers));
    network::mojom::URLResponseHeadPtr responseHead = convertWebURLResponseToHttpResponseHeaders(response);

    if (m_urlLoadClient.get())
        m_urlLoadClient->OnReceiveResponse(std::move(responseHead), std::move(*responseBodyConsumer), std::move(cachedMetadata));
}

void SingleRequestURLLoader::DidReceiveTransferSizeUpdate(int transfer_size_diff)
{
    if (!m_completed && m_urlLoadClient)
        m_urlLoadClient->OnTransferSizeUpdated(transfer_size_diff);
}

void SingleRequestURLLoader::DidFinishLoading(
    base::TimeTicks finish_time, int64_t total_encoded_data_length, uint64_t total_encoded_body_length, int64_t total_decoded_body_length)
{
    network::URLLoaderCompletionStatus status(net::OK);
    status.completion_time = finish_time;
    status.encoded_data_length = total_encoded_data_length;
    status.encoded_body_length = total_encoded_body_length;
    status.decoded_body_length = total_decoded_body_length;
    complete(status);
}

void SingleRequestURLLoader::DidFail(const blink::WebURLError& err, base::TimeTicks finish_time, int64_t total_encoded_data_length, uint64_t total_encoded_body_length,
    int64_t total_decoded_body_length)
{
    network::URLLoaderCompletionStatus status(err.reason());
    status.completion_time = finish_time;
    status.encoded_data_length = total_encoded_data_length;
    status.encoded_body_length = total_encoded_body_length;
    status.decoded_body_length = total_decoded_body_length;
    complete(status);
}

void SingleRequestURLLoader::complete(const network::URLLoaderCompletionStatus& status)
{
    if (m_completed)
        return;
    m_completed = true;
    if (m_urlLoadClient)
        m_urlLoadClient->OnComplete(status);
    m_receiver.reset();
    m_urlLoadClient.reset();
    content::ThreadCall::delayDestroySelf(this, base::SingleThreadTaskRunner::GetCurrentDefault(), 0);
}

void SingleRequestURLLoader::disconnect()
{
    m_loader.reset();
    complete(network::URLLoaderCompletionStatus(net::ERR_ABORTED));
}

//---

void SingleRequestURLLoader::FollowRedirect(const std::vector<std::string>& removed_headers, const ::net::HttpRequestHeaders& modified_headers,
    const ::net::HttpRequestHeaders& modified_cors_exempt_headers, const std::optional<::GURL>& new_url)
{
    if (m_completed || !m_pendingRedirect)
        return;
    net::RedirectInfo redirect = std::move(*m_pendingRedirect);
    m_pendingRedirect.reset();
    if (new_url)
        redirect.new_url = *new_url;
    bool clearUpload = false;
    net::RedirectUtil::UpdateHttpRequest(m_request->url, m_request->method, redirect,
        removed_headers, modified_headers, &m_request->headers, &clearUpload);
    bool clearCorsExemptUpload = false;
    net::RedirectUtil::UpdateHttpRequest(m_request->url, m_request->method, redirect,
        removed_headers, modified_cors_exempt_headers, &m_request->cors_exempt_headers, &clearCorsExemptUpload);
    if (clearUpload)
        m_request->request_body.reset();
    m_request->url = redirect.new_url;
    m_request->method = redirect.new_method;
    m_request->site_for_cookies = redirect.new_site_for_cookies;
    m_request->referrer = GURL(redirect.new_referrer);
    m_request->referrer_policy = redirect.new_referrer_policy;
    startRequest();
}

void SingleRequestURLLoader::SetPriority(::net::RequestPriority priority, int32_t intra_priority_value)
{
    if (m_completed)
        return;
    m_request->priority = priority;
    m_intraPriority = intra_priority_value;
    m_loader->SetPriority(priority, intra_priority_value);
}

void SingleRequestURLLoader::PauseReadingBodyFromNet()
{
    m_bodyPaused = true;
    if (!m_completed)
        m_loader->PauseReadingBody(true);
}

void SingleRequestURLLoader::ResumeReadingBodyFromNet()
{
    m_bodyPaused = false;
    if (!m_completed)
        m_loader->PauseReadingBody(false);
}

//////////////////////////////////////////////////////////////////////////

class SingleReqURLLoaderFactory::HandlerState : public base::RefCountedThreadSafe<SingleReqURLLoaderFactory::HandlerState> {
public:
    explicit HandlerState(RequestHandler handler)
        : m_handler(std::move(handler))
        , m_handlerTaskRunner(base::SequencedTaskRunner::GetCurrentDefault())
    {
    }

    HandlerState(const HandlerState&) = delete;
    HandlerState& operator=(const HandlerState&) = delete;

    void HandleRequest(
        const network::ResourceRequest& resourceRequest, mojo::PendingReceiver<network::mojom::URLLoader> loader, mojo::PendingRemote<network::mojom::URLLoaderClient> client)
    {
        // 如果不在同一线程，有可能是同步请求
//         if (!m_handlerTaskRunner->RunsTasksInCurrentSequence()) {
//             m_handlerTaskRunner->PostTask(
//                 FROM_HERE, base::BindOnce(&HandlerState::HandleRequest, this, resourceRequest, std::move(loader), std::move(client)));
//             return;
//         }

        DCHECK(m_handler);
        std::move(m_handler).Run(!m_handlerTaskRunner->RunsTasksInCurrentSequence(), resourceRequest, std::move(loader), std::move(client));
    }

private:
    friend class base::RefCountedThreadSafe<HandlerState>;

    ~HandlerState()
    {
        if (m_handler) {
            m_handlerTaskRunner->PostTask(FROM_HERE, base::BindOnce(&DropHandlerOnHandlerSequence, std::move(m_handler)));
        }
    }

    static void DropHandlerOnHandlerSequence(RequestHandler handler)
    {
    }

    RequestHandler m_handler;
    const scoped_refptr<base::SequencedTaskRunner> m_handlerTaskRunner;
};

class SingleReqURLLoaderFactory::PendingFactory : public network::PendingSharedURLLoaderFactory {
public:
    explicit PendingFactory(scoped_refptr<HandlerState> state)
        : state_(std::move(state))
    {
    }

    PendingFactory(const PendingFactory&) = delete;
    PendingFactory& operator=(const PendingFactory&) = delete;

    ~PendingFactory() override = default;

    // PendingSharedURLLoaderFactory:
    scoped_refptr<network::SharedURLLoaderFactory> CreateFactory() override
    {
        return new SingleReqURLLoaderFactory(std::move(state_));
    }

private:
    scoped_refptr<HandlerState> state_;
};

SingleReqURLLoaderFactory::SingleReqURLLoaderFactory(RequestHandler handler)
    : state_(base::MakeRefCounted<HandlerState>(std::move(handler)))
{
}

void SingleReqURLLoaderFactory::CreateLoaderAndStart(mojo::PendingReceiver<network::mojom::URLLoader> loader, int32_t request_id, uint32_t options,
    const network::ResourceRequest& request, mojo::PendingRemote<network::mojom::URLLoaderClient> client, const net::MutableNetworkTrafficAnnotationTag& traffic_annotation)
{
    state_->HandleRequest(request, std::move(loader), std::move(client));
}

void SingleReqURLLoaderFactory::Clone(mojo::PendingReceiver<network::mojom::URLLoaderFactory> receiver)
{
    // Pass |this| as the recevier context to make sure this object stays alive
    // while it still has receivers.
    receivers_.Add(this, std::move(receiver), this);
}

std::unique_ptr<network::PendingSharedURLLoaderFactory> SingleReqURLLoaderFactory::Clone()
{
    return std::make_unique<PendingFactory>(state_);
}

SingleReqURLLoaderFactory::SingleReqURLLoaderFactory(scoped_refptr<HandlerState> state)
    : state_(std::move(state))
{
}

SingleReqURLLoaderFactory::~SingleReqURLLoaderFactory() = default;


}