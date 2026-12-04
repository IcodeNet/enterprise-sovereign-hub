using Eunomia.E2E.BlackBox;
using Eunomia.E2E.Harness;

var environment = EunomiaEnvironment.FromEnvironment();
using var http = new HttpClient { BaseAddress = environment.ApiBaseUrl };
var client = new EunomiaApiClient(http);
var runner = new ScenarioRunner(client, environment);

Console.WriteLine($"Running Eunomia E2E AppHost against {environment.ApiBaseUrl}");
Console.WriteLine("Scenario: portfolio optimiser intent contract");

try
{
    var response = await runner.RunPortfolioOptimiserPromptAsync();
    Console.WriteLine($"Intent={response.Intent}; Tool={response.ToolCalled}; Reply={response.Reply}");
}
catch (Exception ex)
{
    Console.Error.WriteLine($"E2E AppHost scenario failed: {ex}");
    Environment.ExitCode = 1;
}
