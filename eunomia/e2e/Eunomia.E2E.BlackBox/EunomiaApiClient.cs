using System.Net.Http.Json;

namespace Eunomia.E2E.BlackBox;

public sealed class EunomiaApiClient
{
    private readonly HttpClient _http;

    public EunomiaApiClient(HttpClient http)
    {
        _http = http;
    }

    public async Task<string> HealthAsync(CancellationToken cancellationToken = default)
    {
        using var response = await _http.GetAsync("/health", cancellationToken);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync(cancellationToken);
    }

    public async Task<ChatResponse> ChatAsync(string bearerToken, string message, CancellationToken cancellationToken = default)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/v1/chat")
        {
            Content = JsonContent.Create(new ChatRequest(message)),
        };
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", bearerToken);

        using var response = await _http.SendAsync(request, cancellationToken);
        response.EnsureSuccessStatusCode();

        var payload = await response.Content.ReadFromJsonAsync<ChatResponse>(cancellationToken: cancellationToken);
        return payload ?? throw new InvalidOperationException("Empty chat response payload.");
    }
}

public sealed record ChatRequest(string Message);

public sealed record ChatResponse(string Reply, string Intent, string? ToolCalled);